// Groupe Appareils distants de la section Général : les iPhone et iPad reliés
// à ce Mac, en ajouter un, en oublier un. La passerelle n'existe que sur Mac :
// General.tsx ne rend ce groupe que là.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Trash2Icon } from "lucide-react";
import { Group, Row } from "../primitives";
import { agoText } from "../../../lib/dateText";
import { t } from "../../../lib/i18n";
import { Button, IconButton, InlineNotice, StatusBadge } from "../../ui";
import { DialogSurface } from "../../ui/DialogSurface";
import { Spinner } from "../../ui/Spinner";
import { showSuccess } from "../../ui/toast";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "../../shadcn/alert-dialog";
import { Input } from "../../shadcn/input";
import {
  adminPageApi, isConnected, localSocketApi, pairingLink,
  type Pairing, type RemoteDevice,
} from "./remoteDevices";
import { remoteDevicesText } from "./remoteDevicesText";
import "./RemoteDevicesGroup.css";

const LS_URL = "atelier-studio.remote-gateway-url";
const LS_ADMIN = "atelier-studio.remote-admin-token";

function DeviceRow({ device, onForget }: { device: RemoteDevice; onForget: () => void }) {
  const text = remoteDevicesText();
  const [asking, setAsking] = useState(false);
  const connected = isConnected(device);
  return (
    <Row title={device.name}
      desc={device.lastSeenAt ? text.lastSeen(agoText(device.lastSeenAt * 1000)) : text.neverSeen}>
      {connected && <StatusBadge status="success">{text.connected}</StatusBadge>}
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogTrigger render={
          <IconButton size="s" label={text.forgetDevice(device.name)} title={text.forget}>
            <Trash2Icon />
          </IconButton>
        } />
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{text.forgetTitle(device.name)}</AlertDialogTitle>
            <AlertDialogDescription>{text.forgetText}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("action.cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => { setAsking(false); onForget(); }}>
              {text.forget}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Row>
  );
}

function PairingDialog({ open, pairing, failure, onRenew, onClose }: {
  open: boolean;
  pairing: Pairing | null;
  failure: string;
  onRenew: () => void;
  onClose: () => void;
}) {
  const text = remoteDevicesText();
  const [copied, setCopied] = useState("");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!open || !pairing) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open, pairing]);

  const left = pairing ? Math.max(0, pairing.expiresAt - Math.floor(now / 1000)) : 0;
  const expired = pairing != null && left === 0;
  const link = pairing ? pairingLink(pairing) : "";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(link);
    } catch {
      // presse-papiers refusé : l'adresse et le code restent sélectionnables
    }
  };

  return (
    <DialogSurface open={open} onOpenChange={(next) => { if (!next) onClose(); }}
      title={text.pairTitle} description={text.pairText} className="pairing">
      {failure && <InlineNotice tone="error">{failure}</InlineNotice>}
      {!failure && !pairing && <div className="pairing-wait"><Spinner /></div>}
      {pairing && (
        <dl className="pairing-words" data-expired={expired || undefined}>
          {pairing.gatewayUrl && <div><dt>{text.address}</dt><dd>{pairing.gatewayUrl}</dd></div>}
          <div><dt>{text.code}</dt><dd className="pairing-code">{pairing.code}</dd></div>
        </dl>
      )}
      <div className="pairing-foot">
        <span className="pairing-left" role={expired ? "status" : "timer"}>
          {expired && text.expired}
          {pairing && !expired && text.expiresIn(`${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`)}
        </span>
        {expired || failure
          ? <Button variant="primary" onClick={onRenew}>{failure ? t("action.retry") : text.newCode}</Button>
          : link && (
            <Button variant="primary" onClick={() => void copy()}>
              {copied === link ? text.linkCopied : text.copyLink}
            </Button>
          )}
      </div>
    </DialogSurface>
  );
}

export function RemoteDevicesGroup({ defaultUrl = "http://127.0.0.1:18765" }: { defaultUrl?: string }) {
  const text = remoteDevicesText();
  const inApp = isTauri();
  const [url, setUrl] = useState(() => localStorage.getItem(LS_URL) || defaultUrl);
  const [admin, setAdmin] = useState(() => localStorage.getItem(LS_ADMIN) || "");
  const [devices, setDevices] = useState<RemoteDevice[] | null>(null);
  const [failure, setFailure] = useState("");
  const [adding, setAdding] = useState(false);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [pairingFailure, setPairingFailure] = useState("");
  // ceux d'avant l'ajout : le premier qui n'y est pas est le nouveau venu
  const known = useRef<Set<string> | null>(null);

  const reachable = inApp || admin !== "";
  const api = useMemo(() => (inApp ? localSocketApi() : adminPageApi(url, admin)), [inApp, url, admin]);

  // dans l'app, une seule cause : la passerelle ne tourne pas ; sa page
  // d'administration, elle, dit ce qui ne va pas (jeton, adresse)
  const reason = useCallback((error: unknown) => (inApp || !(error instanceof Error)
    ? remoteDevicesText().stopped : error.message), [inApp]);

  const refresh = useCallback(async () => {
    if (!reachable) return;
    try {
      const listed = await api.list();
      setDevices(listed.filter((device) => !device.revoked).sort((a, b) => b.lastSeenAt - a.lastSeenAt));
      setFailure("");
    } catch (error) {
      setDevices(null);
      setFailure(reason(error));
    }
  }, [api, reachable, reason]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), adding ? 2_000 : 15_000);
    return () => window.clearInterval(timer);
  }, [refresh, adding]);

  useEffect(() => {
    if (!devices) return;
    const before = known.current;
    if (!adding || !before) {
      known.current = new Set(devices.map((device) => device.deviceId));
      return;
    }
    const newcomer = devices.find((device) => !before.has(device.deviceId));
    if (!newcomer) return;
    setAdding(false);
    showSuccess(remoteDevicesText().added(newcomer.name));
  }, [adding, devices]);

  const pair = async () => {
    setAdding(true);
    setPairing(null);
    setPairingFailure("");
    try {
      setPairing(await api.pair());
    } catch (error) {
      setPairingFailure(reason(error));
    }
  };

  const forget = async (deviceId: string) => {
    try {
      await api.revoke(deviceId);
    } catch (error) {
      setFailure(reason(error));
      return;
    }
    await refresh();
  };

  return (
    <Group label={t("settings.remote-devices")}>
      <Row title={text.devices} desc={text.devicesHint}>
        <Button disabled={!reachable} onClick={() => void pair()}>{text.add}</Button>
      </Row>
      {failure && <InlineNotice tone="warning" className="devices-notice">{failure}</InlineNotice>}
      {devices?.map((device) => (
        <DeviceRow key={device.deviceId} device={device} onForget={() => void forget(device.deviceId)} />
      ))}
      {!inApp && (
        <>
          <Row title={text.gateway}>
            <Input aria-label={text.gateway} className="set-text" value={url} spellCheck={false}
              onChange={(event) => { setUrl(event.target.value); localStorage.setItem(LS_URL, event.target.value); }} />
          </Row>
          <Row title={text.adminToken} desc={text.adminHint}>
            <Input aria-label={text.adminToken} className="set-text" type="password" autoComplete="off" value={admin}
              onChange={(event) => { setAdmin(event.target.value); localStorage.setItem(LS_ADMIN, event.target.value); }} />
          </Row>
        </>
      )}
      <PairingDialog open={adding} pairing={pairing} failure={pairingFailure}
        onRenew={() => void pair()} onClose={() => setAdding(false)} />
    </Group>
  );
}

// AppSnap (Mac seulement) : les deux touches ⌥ capturent la fenêtre d'une
// autre app et l'ajoutent au message du chat ouvert. Le repli « Capture d'une
// autre app » des réglages Atelier ; l'état et les autorisations viennent de
// macOS (lib/appSnap).
import { useEffect, useState } from "react";
import { t, type I18nKey } from "../../../lib/i18n";
import {
  getAppSnapState,
  onAppSnapState,
  requestAppSnapPermissions,
  setAppSnapEnabled,
  type AppSnapPermission,
  type AppSnapState,
} from "../../../lib/appSnap";
import { Button, StatusBadge, showError } from "../../ui";
import { Group, Row, Toggle } from "../primitives";

const PERMISSIONS = [
  { field: "inputMonitoringPermission", title: "appsnap.input-monitoring", desc: "appsnap.input-monitoring-desc" },
  { field: "screenRecordingPermission", title: "appsnap.screen-recording", desc: "appsnap.screen-recording-desc" },
  { field: "accessibilityPermission", title: "appsnap.accessibility", desc: "appsnap.accessibility-desc" },
] as const;

const BADGES: Record<AppSnapPermission, { status: "success" | "error" | "warning"; label: I18nKey }> = {
  granted: { status: "success", label: "appsnap.permission-granted" },
  denied: { status: "error", label: "appsnap.permission-required" },
  unknown: { status: "warning", label: "appsnap.permission-unknown" },
};

export function AppSnapGroup(p: {
  enabled: boolean;
  sound: boolean;
  onEnabled: (enabled: boolean) => void;
  onSound: (sound: boolean) => void;
}) {
  const [state, setState] = useState<AppSnapState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let disposed = false;
    let unlisten = () => {};
    void getAppSnapState()
      .then((next) => { if (!disposed) setState(next); })
      .catch((error) => { if (!disposed) void showError(String(error)); });
    void onAppSnapState((next) => { if (!disposed) setState(next); })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      });
    return () => {
      disposed = true;
      unlisten();
    };
  }, []);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      void showError(t("appsnap.action-failed", { error: String(error) }));
    } finally {
      setBusy(false);
    }
  }

  const toggle = (enabled: boolean) => run(async () => {
    if (enabled) setState(await requestAppSnapPermissions());
    setState(await setAppSnapEnabled(enabled));
    p.onEnabled(enabled);
  });

  const recheck = () => run(async () => {
    const next = await getAppSnapState();
    setState(p.enabled ? await setAppSnapEnabled(true) : next);
  });

  return (
    <>
      <Group>
        <Row title={t("appsnap.enable")} desc={t("appsnap.enable-desc")}>
          <Toggle label={t("appsnap.enable")} checked={p.enabled} onChange={(enabled) => { void toggle(enabled); }} />
        </Row>
        <Row title={t("appsnap.sound")} desc={t("appsnap.sound-desc")}>
          <Toggle label={t("appsnap.sound")} checked={p.sound} onChange={p.onSound} />
        </Row>
      </Group>
      <Group label={t("appsnap.group.permissions")}>
        {PERMISSIONS.map(({ field, title, desc }) => {
          const badge = BADGES[state?.[field] ?? "unknown"];
          return (
            <Row key={field} title={t(title)} desc={t(desc)}>
              <StatusBadge status={badge.status}>{t(badge.label)}</StatusBadge>
            </Row>
          );
        })}
        <Row title={t("appsnap.status")} desc={state?.message || t(`appsnap.status-${state?.status ?? "disabled"}`)}>
          <Button variant="ghost" className="set-btn quiet" disabled={busy} onClick={() => { void recheck(); }}>
            {busy ? t("settings.checking") : t("appsnap.recheck")}
          </Button>
        </Row>
      </Group>
    </>
  );
}

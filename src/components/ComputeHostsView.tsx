// Calculs › Hôtes (chantier 4) : la fiche de chaque hôte (ressources, venvs,
// pièges, quotas) que l'agent lit avant d'écrire une tâche, et le réglage
// « Lancer sans demander ». Les fiches s'importent de Claude Science (sa base
// est lue sans être modifiée) puis s'éditent ici. « Enregistrer » ne se montre
// qu'une fois la fiche modifiée.
//
//   → computeHosts {requestId}                       ← computeHosts { hosts, error? }
//   → computeHostSave {requestId, host, notes?, autoLaunch?} ← idem
//   → computeHostsImport {requestId}                 ← idem + imported
import { useEffect, useRef, useState } from "react";
import { ChevronLeftIcon, ImportIcon } from "lucide-react";
import { t } from "../lib/i18n";
import { wsSend } from "../lib/wsBus";
import { ScrollArea } from "./shadcn/scroll-area";
import { Skeleton } from "./shadcn/skeleton";
import { Switch } from "./shadcn/switch";
import { Textarea } from "./shadcn/textarea";
import { BarGap, SurfaceBar } from "./ui/SurfaceBar";
import { Button, IconButton, InlineNotice } from "./ui";
import "./ComputeHostsView.css";

export type ComputeHostSheet = {
  host: "mac" | "nas" | "narval" | "rorqual";
  label: string;
  configured: boolean;
  notes: string;
  source?: string | null;
  updatedAt?: string | null;
  autoLaunch: boolean;
};

type HostsReply = { type: "computeHosts"; requestId?: string; hosts?: ComputeHostSheet[]; imported?: string[]; error?: string };

let requestSeq = 0;
const nextRequestId = () => `compute-hosts-${Date.now()}-${++requestSeq}`;

export function ComputeHostsView({ onBack, paneControls }: {
  onBack: () => void;
  /** Contrôles du pane (grip + fermeture), au bout de la barre. */
  paneControls?: React.ReactNode;
}) {
  const [hosts, setHosts] = useState<ComputeHostSheet[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [savedHost, setSavedHost] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const pending = useRef(new Map<string, { kind: "load" | "save" | "import"; host?: string }>());

  const send = (payload: Record<string, unknown>, kind: "load" | "save" | "import", host?: string) => {
    const requestId = nextRequestId();
    pending.current.set(requestId, { kind, host });
    if (!wsSend({ ...payload, requestId })) {
      pending.current.delete(requestId);
      setNotice({ text: t("compute.unavailable"), error: true });
      if (kind === "import") setImporting(false);
    }
  };

  useEffect(() => {
    const onMessage = (event: Event) => {
      const msg = (event as CustomEvent<HostsReply>).detail;
      const request = msg?.requestId ? pending.current.get(msg.requestId) : undefined;
      if (!request) return;
      pending.current.delete(msg.requestId!);
      if (msg.hosts) setHosts(msg.hosts);
      if (request.kind === "import") {
        setImporting(false);
        // Une fiche importée remplace le brouillon de son hôte.
        setDrafts((current) => {
          const next = { ...current };
          for (const host of msg.imported ?? []) delete next[host];
          return next;
        });
      }
      if (msg.error) {
        setNotice({ text: msg.error, error: true });
      } else if (request.kind === "import") {
        const imported = new Set(msg.imported ?? []);
        const labels = (msg.hosts ?? []).flatMap((h) => (imported.has(h.host) ? [h.label] : []));
        setNotice({ text: labels.length ? t("compute.hosts-imported", { hosts: labels.join(", ") }) : t("compute.hosts-import-none") });
      } else if (request.kind === "save" && request.host) {
        setSavedHost(request.host);
        setDrafts((current) => {
          const next = { ...current };
          delete next[request.host!];
          return next;
        });
      }
    };
    window.addEventListener("compute-hosts", onMessage);
    return () => window.removeEventListener("compute-hosts", onMessage);
  }, []);

  // Lecture à l'ouverture de la vue (elle est remontée à chaque ouverture).
  useEffect(() => {
    const requestId = nextRequestId();
    pending.current.set(requestId, { kind: "load" });
    if (!wsSend({ type: "computeHosts", requestId })) {
      pending.current.delete(requestId);
      setNotice({ text: t("compute.unavailable"), error: true });
    }
  }, []);

  const importSheets = () => {
    setNotice(null);
    setImporting(true);
    send({ type: "computeHostsImport" }, "import");
  };

  return (
    <>
      <SurfaceBar>
        <IconButton label={t("calculs.back-to-runs")} title={t("calculs.back-to-runs")} onClick={onBack}><ChevronLeftIcon /></IconButton>
        <h2 className="bar-title">{t("compute.hosts-view")}</h2>
        <BarGap />
        <Button variant="ghost" loading={importing} title={t("compute.hosts-import")} aria-label={t("compute.hosts-import")} onClick={importSheets}>
          <ImportIcon /><span className="bar-name">{t("compute.hosts-import")}</span>
        </Button>
        {paneControls && <div className="workspace-pane-controls-slot">{paneControls}</div>}
      </SurfaceBar>
      <ScrollArea className="compute-hosts-scroll">
        <div className="compute-hosts">
          <p className="compute-hosts-intro">{t("compute.hosts-intro")}</p>
          {notice && <InlineNotice tone={notice.error ? "error" : "info"}>{notice.text}</InlineNotice>}
          {!hosts ? (notice?.error ? null : <HostsSkeleton />) : hosts.map((sheet) => (
            <HostSheet
              key={sheet.host}
              sheet={sheet}
              draft={drafts[sheet.host]}
              saved={savedHost === sheet.host}
              onDraft={(value) => {
                setSavedHost(null);
                setDrafts((current) => ({ ...current, [sheet.host]: value }));
              }}
              onAutoLaunch={(checked) => send({ type: "computeHostSave", host: sheet.host, autoLaunch: checked }, "save")}
              onSave={(notes) => send({ type: "computeHostSave", host: sheet.host, notes }, "save", sheet.host)}
            />
          ))}
        </div>
      </ScrollArea>
    </>
  );
}

function HostsSkeleton() {
  return <div className="compute-hosts-skeleton" aria-label={t("compute.hosts-loading")}><Skeleton /><Skeleton /><Skeleton /></div>;
}

/** La fiche d'un hôte : son nom et ce qu'on lui permet, puis ce que l'agent
 *  doit en savoir. */
function HostSheet({ sheet, draft, saved, onDraft, onAutoLaunch, onSave }: {
  sheet: ComputeHostSheet;
  draft: string | undefined;
  saved: boolean;
  onDraft: (value: string) => void;
  onAutoLaunch: (checked: boolean) => void;
  onSave: (notes: string) => void;
}) {
  const dirty = draft != null && draft !== sheet.notes;
  const origin = !sheet.configured ? t("compute.hosts-not-configured")
    : sheet.source?.startsWith("claude-science") ? t("compute.hosts-source") : "";
  return (
    <section className="compute-host" data-host={sheet.host}>
      <header className="compute-host-head">
        <div className="compute-host-name">
          <h3>{sheet.label}</h3>
          {origin && <span className="compute-host-meta">{origin}</span>}
        </div>
        <label className="compute-host-auto" title={t("compute.hosts-auto-hint")}>
          <span>{t("compute.hosts-auto")}</span>
          <Switch
            checked={sheet.autoLaunch}
            aria-label={`${t("compute.hosts-auto")} · ${sheet.label}`}
            className={`switch ${sheet.autoLaunch ? "on" : ""}`}
            onCheckedChange={onAutoLaunch}
          />
        </label>
      </header>
      <Textarea
        className="compute-host-notes"
        value={draft ?? sheet.notes}
        placeholder={t("compute.hosts-placeholder")}
        aria-label={`${sheet.label} · ${t("compute.hosts-placeholder")}`}
        spellCheck={false}
        onChange={(event) => onDraft(event.target.value)}
      />
      {(dirty || saved) && (
        <footer className="compute-host-foot">
          {dirty
            ? <Button variant="secondary" size="sm" onClick={() => onSave(draft)}>{t("compute.hosts-save")}</Button>
            : <span className="compute-host-meta" role="status">{t("compute.hosts-saved")}</span>}
        </footer>
      )}
    </section>
  );
}

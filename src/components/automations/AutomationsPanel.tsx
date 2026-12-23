// Vue « Automatisations » de la colonne : ce qu'Atelier lance à heure fixe.
import { useEffect, useReducer, useState } from "react";
import { EllipsisIcon, PauseIcon, PlayIcon, PlusIcon } from "lucide-react";
import type { Automation } from "../../lib/automations";
import { t } from "../../lib/i18n";
import type { ProviderInfo } from "../../lib/providers";
import type { Thread } from "../../lib/ws";
import { ProviderIcon } from "../icons";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "../shadcn/alert-dialog";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { cx } from "../ui/internal";
import { LazyDropdownMenu } from "../ui/LazyDropdownMenu";
import { RowButton } from "../ui/RowButton";
import { Spinner } from "../ui/Spinner";
import "../SideView.css";
import { AutomationDialog } from "./AutomationDialog";
import { automationText, rhythmText } from "./automationText";
import { useAutomationActions } from "./useAutomationActions";
import "./Automations.css";

/** Un état ne s'écrit que s'il sort de l'ordinaire : elle attend son heure. */
function AutomationState({ automation }: { automation: Automation }) {
  const s = automationText();
  const last = automation.runs?.[0];
  if (last?.status === "IN_PROGRESS") return <span><Spinner size={10} aria-hidden />{s.running}</span>;
  if (automation.status === "PAUSED") return <span>{s.paused}</span>;
  if (last?.status === "FAILED") return <span className="is-failed" title={last.error ?? undefined}>{s.failed}</span>;
  return null;
}

function AutomationRow({ automation, target, place, menuOpen, onMenu, onEdit, onRun, onToggle, onDelete }: {
  automation: Automation;
  target?: Thread;
  /** bulle de la rangée : où elle travaille */
  place: string;
  menuOpen: boolean;
  onMenu: (open: boolean) => void;
  onEdit: () => void;
  onRun: () => void;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const s = automationText();
  const paused = automation.status === "PAUSED";
  const toggle = paused ? s.resume : s.pause;
  const [rhythm, when] = rhythmText(automation);
  return (
    <li
      className={cx("side-view-row automation-row", menuOpen && "menu-open")}
      onContextMenu={(event) => { event.preventDefault(); onMenu(true); }}
    >
      <RowButton
        className="side-view-open"
        title={place}
        onClick={onEdit}
      >
        <span className="side-view-sign" aria-hidden="true">
          <ProviderIcon provider={target?.provider ?? automation.provider} size={12} />
        </span>
        <span className="side-view-name">{automation.name}</span>
        <span className="side-view-meta">
          <AutomationState automation={automation} />
          <span className="side-view-cut">{rhythm}</span>
          {when && <span>{when}</span>}
        </span>
      </RowButton>
      <span className="side-view-acts">
        <IconButton size="s" label={toggle} title={toggle} onClick={onToggle}>
          {paused ? <PlayIcon size={12} /> : <PauseIcon size={12} />}
        </IconButton>
        <LazyDropdownMenu
          open={menuOpen}
          onOpenChange={onMenu}
          align="end"
          label={t("action.more")}
          trigger={(
            <IconButton size="s" label={t("action.more")} aria-haspopup="menu" onClick={() => onMenu(!menuOpen)}>
              <EllipsisIcon size={12} />
            </IconButton>
          )}
          items={[
            { key: "run", label: s.runNow, onSelect: onRun },
            { key: "toggle", label: toggle, onSelect: onToggle },
            { key: "delete", label: t("action.delete"), destructive: true, separatorBefore: true, onSelect: onDelete },
          ]}
        />
      </span>
    </li>
  );
}

export default function AutomationsPanel(p: {
  ws: WebSocket | null;
  /** `null` tant que le serveur n'a pas répondu */
  automations: Automation[] | null;
  /** ce qui est tapé dans la recherche de la colonne */
  query: string;
  threads: Thread[];
  favorites: string[];
  projects: string[];
  projectName: (root: string) => string;
  providers: ProviderInfo[];
  defaultProvider: string;
  preferredThreadId: string | null;
  preferredProjectRoot: string | null;
  onOpenThread: (thread: Thread) => void;
}) {
  const s = automationText();
  const actions = useAutomationActions(p.ws, p.automations);
  const [editing, setEditing] = useState<{ id?: string } | null>(null);
  const [deleting, setDeleting] = useState<Automation | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  // « dans 12 min » reste vrai pendant qu'on le regarde
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const timer = window.setInterval(tick, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  if (!p.automations) return null;
  const list = p.automations;
  const threads = new Map(p.threads.map((thread) => [thread.id, thread]));
  const targetOf = (automation: Automation) =>
    (automation.targetThreadId ? threads.get(automation.targetThreadId) : undefined);
  const needle = p.query.trim().toLocaleLowerCase();
  const rows = needle
    ? list.filter((item) => `${item.name}\n${item.prompt}\n${targetOf(item)?.title ?? ""}`.toLocaleLowerCase().includes(needle))
    : list;
  const edited = editing?.id ? list.find((item) => item.id === editing.id) : undefined;

  return (
    <>
      {!list.length ? (
        <EmptyState
          title={s.empty}
          description={s.emptyText}
          actions={<Button onClick={() => setEditing({})}>{s.create}</Button>}
        />
      ) : (
        <div className="side-view-head">
          <span className="side-view-count">{s.count(list.length)}</span>
          <IconButton label={s.create} title={s.create} onClick={() => setEditing({})}><PlusIcon size={14} /></IconButton>
        </div>
      )}
      {rows.length > 0 && (
        <ul className="side-view-list side-scroll">
          {rows.map((automation) => (
            <AutomationRow
              key={automation.id}
              automation={automation}
              target={targetOf(automation)}
              place={automation.kind === "heartbeat"
                ? s.returnsTo(targetOf(automation)?.title || t("tabs.untitled"))
                : s.opensIn(p.projectName(automation.projectRoot))}
              menuOpen={menu === automation.id}
              onMenu={(open) => setMenu(open ? automation.id : null)}
              onEdit={() => setEditing({ id: automation.id })}
              onRun={() => actions.run(automation.id)}
              onToggle={() => actions.save({
                id: automation.id, status: automation.status === "ACTIVE" ? "PAUSED" : "ACTIVE",
              })}
              onDelete={() => setDeleting(automation)}
            />
          ))}
        </ul>
      )}
      {list.length > 0 && !rows.length && (
        <p className="pnav-empty">{t("sidebar.no-results", { q: p.query.trim() })}</p>
      )}

      {editing && (!editing.id || edited) && (
        <AutomationDialog
          key={editing.id ?? ""}
          automation={edited}
          automations={list}
          threads={p.threads}
          favorites={p.favorites}
          projects={p.projects}
          projectName={p.projectName}
          providers={p.providers}
          defaultProvider={p.defaultProvider}
          preferredThreadId={p.preferredThreadId}
          preferredProjectRoot={p.preferredProjectRoot}
          saving={actions.busy}
          onSave={(automation) => actions.save(automation, () => setEditing(null))}
          onClose={() => setEditing(null)}
          onOpenThread={p.onOpenThread}
        />
      )}
      {deleting && (
        <AlertDialog open onOpenChange={(open) => { if (!open) setDeleting(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{s.deleteTitle(deleting.name)}</AlertDialogTitle>
              <AlertDialogDescription>{s.deleteText}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("action.cancel")}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => { actions.remove(deleting.id); setDeleting(null); }}>
                {t("action.delete")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}

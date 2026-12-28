// Reprendre une session Claude ou Codex commencée ailleurs. Chargé à
// l'ouverture : la colonne ne porte que son bouton.
import { useEffect, useState } from "react";
import { clockText, dayText } from "../../lib/dateText";
import { t } from "../../lib/i18n";
import { wsSend } from "../../lib/wsBus";
import { Popover } from "../shadcn/popover";
import { SearchField, SegmentedControl } from "../ui";
import { MenuPanelContent, MenuPanelItem } from "../ui/MenuPanel";
import "./ResumePopover.css";

export type ResumeProvider = "claude" | "codex";
type Session = { id: string; title: string; mtime: number; projectRoot?: string };

export default function ResumePopover(p: {
  provider: ResumeProvider;
  /** projet dont on liste les sessions ; vide pour les discussions libres */
  root: string;
  anchor: HTMLElement | null;
  onImport: (provider: ResumeProvider, sessionId: string, title: string, projectRoot?: string) => void;
  onClose: () => void;
}) {
  const { root } = p;
  const [chosen, setChosen] = useState<ResumeProvider | null>(null);
  const provider = chosen ?? p.provider;
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    const onSessions = (event: Event) => setSessions((event as CustomEvent).detail);
    window.addEventListener("sessions-list", onSessions);
    return () => window.removeEventListener("sessions-list", onSessions);
  }, []);
  useEffect(() => {
    wsSend({ type: "listSessions", provider, projectRoot: root });
  }, [provider, root]);

  const needle = query.trim().toLocaleLowerCase();
  const found = sessions?.filter((session) =>
    !needle || `${session.title} ${session.projectRoot ?? ""}`.toLocaleLowerCase().includes(needle));
  return (
    <Popover open onOpenChange={(next) => { if (!next) p.onClose(); }}>
      <MenuPanelContent className="resume-pop" anchor={p.anchor} finalFocus={() => p.anchor} side="right" align="start" sideOffset={8}>
        <div className="resume-pop-title">{t("sidebar.resume-title")}</div>
        <SegmentedControl
          label={t("sidebar.resume-title")}
          value={provider}
          onChange={(next) => { setChosen(next as ResumeProvider); setSessions(null); setQuery(""); }}
          options={[{ value: "claude", label: "Claude" }, { value: "codex", label: "Codex" }]}
        />
        <SearchField
          className="resume-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("action.search")}
          aria-label={t("action.search")}
        />
        <div className="resume-list">
          {!sessions && (
            <div className="resume-skeletons" role="status" aria-label={t("sidebar.loading")}>
              {[0, 1, 2].map((row) => <span key={row} className="resume-skeleton" />)}
            </div>
          )}
          {sessions?.length === 0 && <div className="resume-empty">{t("sidebar.no-session")}</div>}
          {found?.map((session) => (
            <MenuPanelItem key={session.id} className="resume-item"
              onClick={() => {
                p.onImport(provider, session.id, session.title, session.projectRoot);
                p.onClose();
              }}>
              <span className="resume-title">{session.title}</span>
              {session.projectRoot && <span className="resume-project">{session.projectRoot.split("/").filter(Boolean).pop()}</span>}
              <span className="resume-date">{dayText(session.mtime)} · {clockText(session.mtime)}</span>
            </MenuPanelItem>
          ))}
        </div>
      </MenuPanelContent>
    </Popover>
  );
}

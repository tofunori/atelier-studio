import { useState } from "react";
import type { Thread } from "../lib/ws";
import type { HighlightEntry } from "../lib/highlightsStore";
import { agoText } from "../lib/dateText";
import { t } from "../lib/i18n";
import { CloseIcon, DownloadIcon } from "./icons";
import { Select } from "./Select";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { IconButton } from "./ui/IconButton";
import { RowButton } from "./ui/RowButton";
import "./SideView.css";

const ALL = "*";
const projectKey = (h: HighlightEntry) => h.projectRoot || h.projectName || "";
const found = (h: HighlightEntry, needle: string) =>
  `${h.text}\n${h.context}\n${h.threadTitle}\n${h.projectName}`.toLocaleLowerCase().includes(needle);

/** Le passage dans son paragraphe ; seul quand le paragraphe n'a pas été gardé. */
function Passage({ entry, open }: { entry: HighlightEntry; open: boolean }) {
  const at = open && entry.context ? entry.context.indexOf(entry.text) : -1;
  if (at < 0) return <>{entry.text}</>;
  return (
    <>
      <span className="hl-around">{entry.context.slice(0, at)}</span>
      {entry.text}
      <span className="hl-around">{entry.context.slice(at + entry.text.length)}</span>
    </>
  );
}

/** Vue « Surlignés » de la colonne : un carnet de passages. Chaque fiche est
 *  une photographie complète (passage, paragraphe, projet, chat, date) : la vue
 *  filtre et montre, sans jamais relire un chat pour retrouver ce qui manque. */
export default function HighlightsPanel(p: {
  highlights: HighlightEntry[];
  threads: Thread[];
  /** ce qui est tapé dans la recherche de la colonne */
  query: string;
  projectName: (root: string) => string;
  filterProject: string | null;
  onSetFilterProject: (root: string | null) => void;
  onRemove: (id: string) => void;
  onOpenChat: (threadId: string, projectRoot: string) => void;
  onExport: () => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const nameOf = (h: HighlightEntry) =>
    (h.projectRoot ? p.projectName(h.projectRoot) : h.projectName) || t("highlights.no-project");
  const projects = new Map<string, { name: string; count: number }>();
  for (const h of p.highlights) {
    const seen = projects.get(projectKey(h));
    if (seen) seen.count += 1;
    else projects.set(projectKey(h), { name: nameOf(h), count: 1 });
  }

  if (!p.highlights.length) {
    return <EmptyState title={t("highlights.empty-title")} description={t("highlights.empty")} />;
  }

  // Un projet sans surligné reste choisi : la liste le nomme et dit qu'elle est vide.
  const filter = p.filterProject;
  const shown = filter == null ? p.highlights : p.highlights.filter((h) => projectKey(h) === filter);
  const needle = p.query.trim().toLocaleLowerCase();
  const rows = needle ? shown.filter((h) => found(h, needle)) : shown;
  const choices = [
    { value: ALL, label: `${t("highlights.all-projects")} · ${p.highlights.length}` },
    ...[...projects].map(([key, project]) => ({ value: key, label: `${project.name} · ${project.count}` })),
    ...(filter != null && !projects.has(filter) ? [{ value: filter, label: `${p.projectName(filter)} · 0` }] : []),
  ];

  return (
    <>
      <div className="side-view-head">
        {choices.length > 2 ? (
          <Select
            compact
            value={filter ?? ALL}
            onChange={(value) => p.onSetFilterProject(value === ALL ? null : value)}
            options={choices}
            ariaLabel={t("highlights.filter")}
          />
        ) : (
          <span className="side-view-count">{t("highlights.count", { n: p.highlights.length })}</span>
        )}
        <IconButton label={t("highlights.export")} title={t("highlights.export")} onClick={p.onExport}>
          <DownloadIcon size={14} />
        </IconButton>
      </div>
      {rows.length > 0 ? (
        <ul className="side-view-list side-scroll">
          {rows.map((h) => {
            const open = openId === h.id;
            const thread = h.threadId ? p.threads.find((candidate) => candidate.id === h.threadId) : undefined;
            // le chat suffit quand la liste ne montre qu'un projet
            const from = filter == null && projects.size > 1
              ? nameOf(h)
              : thread?.title || h.threadTitle || t("tabs.untitled");
            return (
              <li key={h.id} className="side-view-row hl-row" data-kind={h.kind} data-open={open || undefined}>
                <RowButton className="side-view-open" aria-expanded={open} onClick={() => setOpenId(open ? null : h.id)}>
                  <span className="side-view-sign" aria-hidden="true" />
                  <span className="hl-passage"><Passage entry={h} open={open} /></span>
                  <span className="side-view-meta">
                    <span className="side-view-cut">{from}</span>
                    <span>{agoText(h.createdAt)}</span>
                  </span>
                </RowButton>
                {open && thread && (
                  <Button variant="ghost" className="hl-open-chat" onClick={() => p.onOpenChat(h.threadId, h.projectRoot)}>
                    {t("highlights.open-chat")}
                  </Button>
                )}
                <span className="side-view-acts">
                  <IconButton size="s" label={t("highlights.remove")} title={t("highlights.remove")} onClick={() => p.onRemove(h.id)}>
                    <CloseIcon size={12} />
                  </IconButton>
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="side-view-none">
          {needle ? t("sidebar.no-results", { q: p.query.trim() }) : t("highlights.none-in-project")}
        </p>
      )}
    </>
  );
}

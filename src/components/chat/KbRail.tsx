// Le rail de la base : les vues, puis les dossiers de l'utilisateur. Une source
// glissée sur un dossier s'y range. Dans un volet étroit, le rail s'efface : le
// menu « Vue » de la barre dit la même chose, et seul le champ qui nomme un
// nouveau dossier reste ici.
import { useRef, useState, type ReactNode } from "react";
import { ArchiveIcon, FolderIcon, LayersIcon, PaperclipIcon, PlusIcon } from "lucide-react";
import type { KbCollection } from "../../lib/kbSources";
import { Input } from "../shadcn/input";
import { IconButton } from "../ui/IconButton";
import { RowButton } from "../ui/RowButton";
import { strings, type KbView } from "./knowledgeModel";

/** Un compte à zéro ne dit rien : la rangée reste nue. */
const count = (n: number) => (n > 0 ? <span className="kbs-rail-n">{n}</span> : null);

function FolderNameField(p: { onDone: (title: string) => void }) {
  const s = strings();
  const [title, setTitle] = useState("");
  // Entrée, Échap puis la perte de focus : une seule réponse par champ.
  const finished = useRef(false);
  const finish = (name: string) => {
    if (finished.current) return;
    finished.current = true;
    p.onDone(name.trim());
  };
  return (
    <Input
      autoFocus
      className="kbs-rail-input"
      aria-label={s.folderName}
      placeholder={s.folderName}
      value={title}
      onChange={(event) => setTitle(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          finish(title);
        }
        if (event.key === "Escape") finish("");
      }}
      onBlur={() => finish(title)}
    />
  );
}

export function KbRail(p: {
  view: KbView;
  onView: (view: KbView) => void;
  counts: { all: number; attached: number; archived: number };
  folders: (KbCollection & { count: number })[];
  /** Le champ qui nomme un nouveau dossier est ouvert. */
  naming: boolean;
  onNaming: (open: boolean) => void;
  onCreate?: (title: string) => void;
  /** Une ou plusieurs sources viennent d'être déposées sur ce dossier. */
  onDrop?: (slug: string) => void;
}) {
  const s = strings();
  const [over, setOver] = useState<string | null>(null);

  function item(view: KbView, label: string, icon: ReactNode, n: number, slug?: string) {
    const droppable = slug !== undefined && p.onDrop;
    return (
      <RowButton
        key={view}
        className={`kbs-rail-item${p.view === view ? " on" : ""}${over === view ? " drop" : ""}`}
        aria-pressed={p.view === view}
        title={slug === undefined ? undefined : label}
        onClick={() => p.onView(view)}
        onDragOver={droppable ? (event) => { event.preventDefault(); setOver(view); } : undefined}
        onDragLeave={droppable ? () => setOver((current) => (current === view ? null : current)) : undefined}
        onDrop={droppable ? (event) => {
          event.preventDefault();
          setOver(null);
          p.onDrop?.(slug);
        } : undefined}
      >
        {icon}
        <span className="kbs-rail-name">{label}</span>
        {count(n)}
      </RowButton>
    );
  }

  return (
    <nav className="kbs-rail" aria-label={s.rail} data-naming={p.naming || undefined}>
      {item("all", s.all, <LayersIcon />, p.counts.all)}
      {item("attached", s.attached, <PaperclipIcon />, p.counts.attached)}
      {item("archived", s.archived, <ArchiveIcon />, p.counts.archived)}
      <div className="kbs-rail-title">
        <span>{s.folders}</span>
        {p.onCreate && (
          <IconButton size="s" label={s.newFolder} title={s.newFolder} onClick={() => p.onNaming(true)}>
            <PlusIcon />
          </IconButton>
        )}
      </div>
      {p.naming && (
        <FolderNameField
          onDone={(title) => {
            if (title) p.onCreate?.(title);
            p.onNaming(false);
          }}
        />
      )}
      {p.folders.map((folder) => item(`coll:${folder.slug}`, folder.title, <FolderIcon />, folder.count, folder.slug))}
      {p.folders.length === 0 && !p.naming && <p className="kbs-rail-note">{s.foldersEmpty}</p>}
    </nav>
  );
}

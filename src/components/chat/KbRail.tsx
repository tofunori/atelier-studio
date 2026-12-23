// Le rail de la base : les vues, puis les dossiers de l'utilisateur. Une source
// glissée sur un dossier s'y range. Dans un volet étroit, le rail s'efface : le
// menu « Vue » de la barre dit la même chose, et seul le champ qui nomme un
// nouveau dossier reste ici.
import { useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { ArchiveIcon, FolderIcon, LayersIcon, PaperclipIcon, PlusIcon } from "lucide-react";
import type { KbCollection } from "../../lib/kbSources";
import { Input } from "../shadcn/input";
import { IconButton } from "../ui/IconButton";
import { RailItem, RailTitle, SurfaceRail } from "../ui/SurfaceRail";
import { strings, type KbView } from "./knowledgeModel";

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

  const item = (view: KbView, label: string, icon: ReactNode, n: number, drop?: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <RailItem
      key={view}
      icon={icon}
      label={label}
      count={n}
      current={p.view === view}
      className={over === view ? "drop" : undefined}
      onClick={() => p.onView(view)}
      {...drop}
    />
  );

  function folder({ slug, title, count }: KbCollection & { count: number }) {
    const view: KbView = `coll:${slug}`;
    return item(view, title, <FolderIcon />, count, p.onDrop && {
      onDragOver: (event) => { event.preventDefault(); setOver(view); },
      onDragLeave: () => setOver((current) => (current === view ? null : current)),
      onDrop: (event) => {
        event.preventDefault();
        setOver(null);
        p.onDrop?.(slug);
      },
    });
  }

  return (
    <SurfaceRail aria-label={s.rail} data-naming={p.naming || undefined}>
      {item("all", s.all, <LayersIcon />, p.counts.all)}
      {item("attached", s.attached, <PaperclipIcon />, p.counts.attached)}
      {item("archived", s.archived, <ArchiveIcon />, p.counts.archived)}
      <RailTitle action={p.onCreate && (
        <IconButton size="s" label={s.newFolder} title={s.newFolder} onClick={() => p.onNaming(true)}>
          <PlusIcon />
        </IconButton>
      )}>
        {s.folders}
      </RailTitle>
      {p.naming && (
        <FolderNameField
          onDone={(title) => {
            if (title) p.onCreate?.(title);
            p.onNaming(false);
          }}
        />
      )}
      {p.folders.map(folder)}
      {p.folders.length === 0 && !p.naming && <p className="kbs-rail-note">{s.foldersEmpty}</p>}
    </SurfaceRail>
  );
}

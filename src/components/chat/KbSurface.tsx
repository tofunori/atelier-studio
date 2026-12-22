// Surface « Connaissances » : ce que l'utilisateur donne à lire aux agents.
//
// Deux territoires, deux onglets en tête de barre. La BASE est ce qu'il a choisi
// et ce qu'il range ; RAGDOC est le dépôt où ses articles entrent et s'indexent
// (components/RagdocWorkspace). Ils n'ont pas la même vie : les mélanger faisait
// grossir la base à chaque ingestion.
//
// La base (redesign 2026-08-22, décidé avec Thierry) :
//   - un RAIL à gauche : les vues (toutes, jointes, archivées) et les dossiers,
//     où l'on dépose une source en la glissant ;
//   - la sélection SANS mode : l'icône de type devient une case sous le
//     pointeur, ⇧-clic prend une plage, ⌘-clic ajoute, ⌘A tout, ⌫ supprime ;
//   - un contrôle, un sens : la case sélectionne, le trombone joint la
//     conversation, la rangée ouvre ;
//   - la suppression est immédiate et réversible 8 s (lib/kbTrash), sans modale.
//
// La barre suit la main : elle cherche et ajoute ; dès qu'une source est
// sélectionnée, elle propose à la même place ce que l'on peut en faire.
//
// Ragdoc non configuré (`ragdoc={false}`, Réglages › Intégrations) : ni onglet
// du dépôt, ni import d'article, ni DOI, ni recherche du corpus, ni « Envoyer à
// Ragdoc ». La base reste entière ; « … » dit où l'activer.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ArchiveIcon, ArchiveRestoreIcon, EllipsisIcon, FolderInputIcon, LayersIcon, LinkIcon,
  ListChecksIcon, PaperclipIcon, PlusIcon, Trash2Icon, XIcon,
} from "lucide-react";
import { startDoiImport } from "../../lib/articleImports";
import { t } from "../../lib/i18n";
import type { KbCollection, KbSource } from "../../lib/kbSources";
import {
  kbTrashBatchSnapshot, kbTrashSnapshot, scheduleKbRemove, subscribeKbTrash, undoKbRemove,
} from "../../lib/kbTrash";
import { openSettingsAt } from "../../lib/openSettings";
import { clearPendingPassageOpen, consumePendingPassageOpen } from "../../lib/pendingPassageOpen";
import { ChevronIcon, SearchIcon } from "../icons";
import { saveSection } from "../ragdoc/ragdocModel";
import { Input } from "../shadcn/input";
import { Textarea } from "../shadcn/textarea";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { InlineNotice } from "../ui/InlineNotice";
import { LazyDropdownMenu, type LazyDropdownMenuItem } from "../ui/LazyDropdownMenu";
import { RowButton } from "../ui/RowButton";
import { SearchField } from "../ui/SearchField";
import { Spinner } from "../ui/Spinner";
import { BarGap, BarSep, SurfaceBar, SurfaceFoot } from "../ui/SurfaceBar";
import { Tabs, TabsList, TabsTrigger } from "../ui/Tabs";
import { KindIcon, type GbrainSectionProps } from "./KbPicker";
import { KbRail } from "./KbRail";
import { KbRowView } from "./KbRow";
import {
  buildRows, collectionsOf, readQuery, strings, TYPES, type KbFilter, type KbRow, type KbView,
} from "./knowledgeModel";
import SourceReader, { type ReaderTarget } from "./SourceReader";
import "./KbSurface.css";

type Tab = "base" | "ragdoc";

/** Ce que la barre propose de faire de ce qu'on vient d'y mettre. */
function ActionRow(p: { icon: ReactNode; label: string; onClick: () => void }) {
  return (
    <RowButton className="kbs-action" onClick={p.onClick}>
      <span className="kbs-action-icon">{p.icon}</span>
      <span className="kbs-name">{p.label}</span>
      <kbd>↵</kbd>
    </RowButton>
  );
}

function NoteForm(p: { onSave: (title: string, text: string) => void; onClose: () => void }) {
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const empty = !title.trim() && !text.trim();
  return (
    <form
      className="kbs-note"
      onKeyDown={(event) => { if (event.key === "Escape") p.onClose(); }}
      onSubmit={(event) => {
        event.preventDefault();
        if (empty) return;
        p.onSave(title.trim(), text.trim());
        p.onClose();
      }}
    >
      <Input
        autoFocus
        aria-label={t("kb.note-title")}
        placeholder={t("kb.note-title")}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
      />
      <Textarea
        variant="bare"
        aria-label={t("kb.note-text")}
        placeholder={t("kb.note-text")}
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={3}
      />
      <div className="kbs-note-actions">
        <Button variant="ghost" onClick={p.onClose}>{t("action.cancel")}</Button>
        <Button type="submit" disabled={empty}>{t("kb.note-save")}</Button>
      </div>
    </form>
  );
}

export default function KbSurface(p: {
  sources: KbSource[];
  attached: string[];
  fullContent: string[];
  /** Chargement de la base en cours, ou raison pour laquelle elle manque. */
  sourcesStatus?: string | null;
  /** Conversation que le trombone joint. */
  threadTitle?: string;
  error: string | null;
  onDismissError?: () => void;
  onToggle: (id: string) => void;
  onToggleFull: (id: string) => void;
  /** Suppression d'une source OU d'une sélection : passe par la corbeille. */
  onRemoveSources: (ids: string[]) => void;
  /** « Envoyer à Ragdoc » : absent quand Ragdoc n'est pas configuré. */
  onPromote?: (id: string) => void;
  onResync?: (slug: string) => void;
  /** Archivage d'une source ou d'un lot ; `off` désarchive. */
  onArchive?: (ids: string[], off: boolean) => void;
  archived?: { count: number; sources: KbSource[] };
  /** Dossiers (collections du registre). */
  collections?: KbCollection[];
  /** Dossier regardé, ou null : ce que l'on ajoute alors y entre. */
  onFolder?: (slug: string | null) => void;
  onCreateCollection?: (title: string) => void;
  onTag?: (ids: string[], slug: string, off: boolean) => void;
  onAddFiles: () => void;
  onAddFolder: () => void;
  onAddNote: (title: string, text: string) => void;
  onAddUrl: (url: string) => void;
  onAddArticle?: () => void;
  onBatchAttach?: (ids: string[]) => void;
  /** Recherche de passages dans Ragdoc, depuis la même barre. */
  gbrain?: GbrainSectionProps;
  /** Ragdoc configuré ? Absent = oui (tests, anciens appelants). */
  ragdoc?: boolean;
  /** Nombre d'articles du dépôt, une fois connus. */
  ragdocCount?: number;
  /** L'espace Ragdoc ; il reçoit les onglets à poser en tête de sa barre. */
  ragdocWorkspace?: (lead: ReactNode) => ReactNode;
}) {
  const s = strings();
  const ragdocOn = p.ragdoc !== false;
  const [query, setQuery] = useState("");
  const [type, setType] = useState<KbFilter>("all");
  const [view, setView] = useState<KbView>("all");
  const [menu, setMenu] = useState<"view" | "type" | "add" | "more" | "file" | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  // Sélection ordonnée : l'ordre sert aux plages ⇧-clic et aux actions de lot.
  const [selection, setSelection] = useState<string[]>([]);
  const anchorRef = useRef<string | null>(null);
  const dragRef = useRef<string[]>([]);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [tabState, setTabState] = useState<Tab>("base");
  // Le dépôt n'existe pas sans Ragdoc : l'onglet retombe sur la base.
  const tab = ragdocOn ? tabState : "base";
  // Document ouvert en lecture : le lecteur remplace la liste, avec un retour.
  // Pas de modale, une lecture d'article dure. `quote` est la citation à
  // surligner (carte passage du chat) ; une ouverture ordinaire n'en a pas.
  const [reading, setReading] = useState<{ target: ReaderTarget; quote?: string } | null>(null);

  // Ouverture depuis une carte passage du chat (md.tsx) : App.tsx bascule la
  // surface, ce composant ouvre le lecteur.
  //
  // L'événement part de façon SYNCHRONE au moment où App.tsx bascule la surface,
  // mais ce composant ne monte qu'au rendu SUIVANT : au premier clic, personne
  // n'écoute encore. L'émetteur pose donc une entrée dans pendingPassageOpen
  // AVANT le dispatch ; on la consomme au montage. Un événement reçu en direct
  // l'efface, sinon un remontage sans rapport la rejouerait.
  useEffect(() => {
    const show = (kind: "gbrain" | "ragdoc", detail: { slug?: string; quote?: string } | undefined) => {
      if (detail?.slug) setReading({ target: { kind, slug: detail.slug }, quote: detail.quote || undefined });
    };
    const onLive = (kind: "gbrain" | "ragdoc") => (event: Event) => {
      clearPendingPassageOpen();
      show(kind, (event as CustomEvent).detail);
    };
    const onGbrain = onLive("gbrain");
    const onRagdoc = onLive("ragdoc");
    window.addEventListener("kb-open-gbrain-passage", onGbrain);
    window.addEventListener("kb-open-ragdoc-passage", onRagdoc);
    const pending = consumePendingPassageOpen();
    if (pending?.kind === "gbrain" || pending?.kind === "ragdoc") {
      show(pending.kind, pending.detail as { slug?: string; quote?: string } | undefined);
    }
    return () => {
      window.removeEventListener("kb-open-gbrain-passage", onGbrain);
      window.removeEventListener("kb-open-ragdoc-passage", onRagdoc);
    };
  }, []);

  // Corbeille : les sources en attente de suppression sont déjà hors de la
  // liste pendant que le bandeau d'annulation court.
  const trashIds = useSyncExternalStore(subscribeKbTrash, kbTrashSnapshot);
  const trashBatch = useSyncExternalStore(subscribeKbTrash, kbTrashBatchSnapshot);
  const kept = useMemo(() => p.sources.filter((source) => !trashIds.includes(source.id)), [p.sources, trashIds]);
  const archivedSources = useMemo(
    () => (p.archived?.sources ?? []).filter((source) => !trashIds.includes(source.id)),
    [p.archived?.sources, trashIds],
  );
  const archivedCount = Math.max(0, (p.archived?.count ?? 0) - ((p.archived?.sources.length ?? 0) - archivedSources.length));
  const attachedCount = kept.filter((source) => p.attached.includes(source.id)).length;

  const archivedView = view === "archived";
  const collections = p.collections ?? [];
  const folders = collections.map((folder) => ({
    ...folder,
    count: kept.filter((source) => collectionsOf(source).includes(folder.slug)).length,
  }));
  const folderTitle = (slug: string) => collections.find((folder) => folder.slug === slug)?.title ?? slug;
  const rows = useMemo(() => buildRows(archivedView ? archivedSources : kept), [archivedView, archivedSources, kept]);

  // La vue, avant le filtre de type et la recherche : c'est sur elle que
  // comptent les types, et c'est d'elle que le pied dit « 3 sur 8 ».
  const inView = rows.filter((row) => {
    if (view === "attached") return p.attached.includes(row.id);
    if (view.startsWith("coll:")) return collectionsOf(row.source).includes(view.slice(5));
    return true;
  });
  const typeCounts = new Map<KbFilter, number>();
  for (const row of inView) typeCounts.set(row.filter, (typeCounts.get(row.filter) ?? 0) + 1);

  const text = query.trim();
  const needle = text.toLowerCase();
  const { url, doi } = readQuery(query, ragdocOn);
  const visible = inView.filter((row) => (type === "all" || row.filter === type)
    && (!needle || `${row.title} ${row.slug ?? ""} ${row.source.origin ?? ""}`.toLowerCase().includes(needle)));
  const visibleIds = visible.map((row) => row.id);
  // Une action de lot porte toujours sur ce qu'on voit.
  const selected = selection.filter((id) => visibleIds.includes(id));
  const allSelected = visibleIds.length > 0 && selected.length === visibleIds.length;
  const canSearchRagdoc = Boolean(p.gbrain) && !url && !doi && needle.length >= 2;

  const folder = view.startsWith("coll:") ? view.slice(5) : null;
  const { onFolder } = p;
  useEffect(() => { onFolder?.(folder); });

  function clearSelection() {
    anchorRef.current = null;
    setSelection([]);
  }

  function selectAll() {
    anchorRef.current = visibleIds[0] ?? null;
    setSelection(visibleIds);
  }

  function show(next: KbView) {
    setView(next);
    clearSelection();
  }

  function switchTab(next: Tab) {
    setTabState(next);
    clearSelection();
  }

  /** Ce qui entre dans Ragdoc se suit dans sa file : on y va avec lui. */
  function showImports() {
    saveSection("import");
    switchTab("ragdoc");
  }

  function submit() {
    if (!text) return;
    if (doi) {
      showImports();
      startDoiImport(doi, { background: true });
      setQuery("");
    } else if (url) {
      p.onAddUrl(url);
      setQuery("");
    } else {
      p.gbrain?.onQueryChange(text);
      p.gbrain?.onSearch(text);
    }
  }

  /** Clic simple : bascule. ⇧-clic : la plage depuis l'ancre. */
  function pick(id: string, range: boolean) {
    const from = anchorRef.current ? visibleIds.indexOf(anchorRef.current) : -1;
    const to = visibleIds.indexOf(id);
    if (range && from > -1 && to > -1) {
      const between = visibleIds.slice(Math.min(from, to), Math.max(from, to) + 1);
      setSelection([...selected, ...between.filter((other) => !selected.includes(other))]);
      return;
    }
    anchorRef.current = id;
    setSelection(selected.includes(id) ? selected.filter((other) => other !== id) : [...selected, id]);
  }

  function remove(ids: string[]) {
    if (!ids.length) return;
    const titles = ids.map((id) => p.sources.find((source) => source.id === id)?.title ?? "").filter(Boolean);
    clearSelection();
    scheduleKbRemove(ids, p.onRemoveSources, { titles });
  }

  function file(ids: string[], slug: string, off: boolean) {
    if (!ids.length) return;
    p.onTag?.(ids, slug, off);
    if (!off) clearSelection();
  }

  function archive(ids: string[]) {
    if (!ids.length) return;
    p.onArchive?.(ids, archivedView);
    clearSelection();
  }

  // Les raccourcis n'entrent en jeu qu'une fois la sélection commencée ou le
  // focus dans le volet, sinon ⌘A volerait la sélection de texte du compositeur.
  useEffect(() => {
    if (tab !== "base" || reading) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // La cible peut être window (raccourci global, tests) : pas un Node.
      const el = event.target instanceof HTMLElement ? event.target : null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (!selected.length && !(el && panelRef.current?.contains(el))) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
        event.preventDefault();
        selectAll();
      } else if (event.key === "Escape" && selected.length) {
        clearSelection();
      } else if ((event.key === "Backspace" || event.key === "Delete") && selected.length) {
        event.preventDefault();
        remove(selected);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const menuState = (name: NonNullable<typeof menu>) => ({
    open: menu === name,
    onOpenChange: (open: boolean) => setMenu(open ? name : null),
  });

  const newFolderItem = (separated: boolean): LazyDropdownMenuItem[] => (p.onCreateCollection
    ? [{ key: "new-folder", separatorBefore: separated, label: `${s.newFolder}…`, onSelect: () => setNaming(true) }]
    : []);

  /** Les dossiers où ranger ces sources ; `current` porte la coche. */
  function folderItems(ids: string[], current: string[] = []): LazyDropdownMenuItem[] {
    return [
      ...collections.map((folder) => {
        const on = current.includes(folder.slug);
        return {
          key: `folder-${folder.slug}`,
          label: folder.title,
          checked: on,
          keepOpen: false,
          onSelect: () => file(ids, folder.slug, on),
        };
      }),
      ...newFolderItem(collections.length > 0),
    ];
  }

  function rowMenu(row: KbRow): LazyDropdownMenuItem[] {
    const { id, slug, source } = row;
    const full = p.fullContent.includes(id);
    return [
      { key: "open", label: s.open, onSelect: () => setReading({ target: { kind: "source", id } }) },
      { key: "attach", label: p.attached.includes(id) ? s.detach : s.attach, onSelect: () => p.onToggle(id) },
      { key: "full", label: full ? s.fullOff : s.fullOn, onSelect: () => p.onToggleFull(id) },
      ...(p.onTag ? [{
        key: "classify", separatorBefore: true, label: s.classify, children: folderItems([id], collectionsOf(source)),
      }] : []),
      ...(p.onPromote ? [{
        key: "promote", separatorBefore: !p.onTag, label: t("kb.promote"), onSelect: () => p.onPromote?.(id),
      }] : []),
      ...(source.kind === "ragdoc" && slug && p.onResync ? [{
        key: "resync", label: t("kb.gbrain-resync"), onSelect: () => p.onResync?.(slug),
      }] : []),
      ...(p.onArchive ? [{
        key: "archive", separatorBefore: true, label: t(archivedView ? "kb.unarchive" : "kb.archive"), onSelect: () => archive([id]),
      }] : []),
      {
        key: "remove", separatorBefore: !p.onArchive, destructive: true, label: t("kb.remove-source"), onSelect: () => remove([id]),
      },
    ];
  }

  const viewLabel = view === "all" ? s.all
    : view === "attached" ? s.attached
      : view === "archived" ? s.archived
        : folderTitle(view.slice(5));
  const withCount = (label: string, n: number) => (
    <><span className="kbs-item-name">{label}</span>{n > 0 && <span className="kbs-item-n">{n}</span>}</>
  );
  const viewItem = (key: KbView, label: string, n: number): LazyDropdownMenuItem => ({
    key, label: withCount(label, n), checked: view === key, keepOpen: false, onSelect: () => show(key),
  });
  const typeItems: LazyDropdownMenuItem[] = [
    {
      key: "type-all", label: withCount(s.allTypes, inView.length), checked: type === "all", keepOpen: false,
      onSelect: () => setType("all"),
    },
    ...TYPES.filter((key) => typeCounts.has(key) || type === key).map((key) => ({
      key: `type-${key}`, label: withCount(s.types[key], typeCounts.get(key) ?? 0), checked: type === key, keepOpen: false,
      onSelect: () => setType(key),
    })),
  ];

  if (reading) {
    const { target, quote } = reading;
    return (
      <div className="kbs">
        <SourceReader
          target={target}
          backLabel={tab === "ragdoc" ? s.backRagdoc : s.backBase}
          onClose={() => setReading(null)}
          onPin={target.kind === "ragdoc" ? p.gbrain?.onPin : undefined}
          onToggleFull={p.onToggleFull}
          full={target.kind === "source" && p.fullContent.includes(target.id)}
          highlightQuote={quote}
        />
      </div>
    );
  }

  const tabs = ragdocOn ? (
    <Tabs className="kbs-tabs" value={tab} onValueChange={(next) => switchTab(next as Tab)}>
      <TabsList aria-label={s.tabs}>
        <TabsTrigger value="base">{s.base}{kept.length > 0 && <span className="bar-count">{kept.length}</span>}</TabsTrigger>
        <TabsTrigger value="ragdoc">{s.ragdoc}{p.ragdocCount ? <span className="bar-count">{p.ragdocCount}</span> : null}</TabsTrigger>
      </TabsList>
    </Tabs>
  ) : null;

  const undo = trashBatch && (
    <div className="kbs-undo" role="status">
      <span>{trashBatch.ids.length > 1 ? s.removed(trashBatch.ids.length) : s.removedOne(trashBatch.titles[0] ?? "")}</span>
      <Button size="sm" onClick={undoKbRemove}>{s.undo}</Button>
    </div>
  );

  if (tab === "ragdoc" && p.ragdocWorkspace) return <div className="kbs">{p.ragdocWorkspace(tabs)}{undo}</div>;

  const selectionBar = (
    <SurfaceBar>
      <IconButton label={s.clear} title={s.clear} onClick={clearSelection}><XIcon /></IconButton>
      <span className="bar-title" role="status">{s.selected(selected.length)}</span>
      {!allSelected && (
        <Button variant="ghost" title={s.selectAll} onClick={selectAll}>
          <ListChecksIcon /><span className="bar-name">{s.selectAll}</span>
        </Button>
      )}
      <BarGap />
      {p.onBatchAttach && (
        <Button variant="ghost" title={s.attach} onClick={() => { p.onBatchAttach?.(selected); clearSelection(); }}>
          <PaperclipIcon /><span className="bar-name">{s.join}</span>
        </Button>
      )}
      {p.onTag && (
        <LazyDropdownMenu
          {...menuState("file")}
          align="end"
          label={s.classify}
          trigger={(
            <Button variant="ghost" aria-haspopup="menu" title={s.classify}>
              <FolderInputIcon /><span className="bar-name">{s.file}</span><ChevronIcon open />
            </Button>
          )}
          items={folderItems(selected)}
        />
      )}
      {p.onArchive && (
        <Button variant="ghost" title={t(archivedView ? "kb.unarchive" : "kb.archive")} onClick={() => archive(selected)}>
          {archivedView ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
          <span className="bar-name">{t(archivedView ? "kb.unarchive" : "kb.archive")}</span>
        </Button>
      )}
      <Button variant="ghost" title={t("kb.remove-source")} onClick={() => remove(selected)}>
        <Trash2Icon /><span className="bar-name">{s.remove}</span>
      </Button>
    </SurfaceBar>
  );

  const bar = (
    <SurfaceBar>
      {tabs}
      {tabs && <BarSep />}
      <LazyDropdownMenu
        {...menuState("view")}
        align="start"
        label={s.view}
        trigger={(
          <Button
            variant="ghost" className="kbs-where" aria-haspopup="menu" title={s.rail}
            aria-pressed={view !== "all" || type !== "all"}
          >
            <LayersIcon />
            <span className="kbs-item-name">{type === "all" ? viewLabel : s.types[type]}</span>
            <ChevronIcon open />
          </Button>
        )}
        groups={[
          {
            key: "views",
            items: [
              viewItem("all", s.all, kept.length),
              viewItem("attached", s.attached, attachedCount),
              viewItem("archived", s.archived, archivedCount),
            ],
          },
          ...(folders.length ? [{
            key: "folders", label: s.folders,
            items: folders.map((folder) => viewItem(`coll:${folder.slug}`, folder.title, folder.count)),
          }] : []),
          { key: "types", label: s.type, items: typeItems },
        ]}
      />
      <SearchField
        className="kbs-search"
        placeholder={s.search}
        aria-label={s.search}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          submit();
        }}
      />
      {/* Un seul type, ou rien : il n'y a pas de tri à offrir. */}
      {(typeCounts.size > 1 || type !== "all") && (
        <LazyDropdownMenu
          {...menuState("type")}
          align="start"
          label={s.type}
          trigger={(
            <Button variant="ghost" className="kbs-type" aria-haspopup="menu" aria-pressed={type !== "all"}>
              <span>{type === "all" ? s.type : s.types[type]}</span><ChevronIcon open />
            </Button>
          )}
          items={typeItems}
        />
      )}
      <BarGap />
      <LazyDropdownMenu
        {...menuState("add")}
        align="end"
        label={s.add}
        trigger={(
          <Button variant="ghost" aria-haspopup="menu" title={s.add}>
            <PlusIcon /><span className="bar-name">{s.add}</span>
          </Button>
        )}
        items={[
          { key: "files", label: t("kb.add-file"), onSelect: () => p.onAddFiles() },
          { key: "folder", label: t("kb.add-folder"), onSelect: () => p.onAddFolder() },
          { key: "note", label: t("kb.add-note"), onSelect: () => setNoteOpen(true) },
          // L'import d'article n'ajoute rien à la base : il alimente le dépôt.
          ...(ragdocOn ? [{
            key: "article",
            separatorBefore: true,
            label: s.addArticle,
            onSelect: () => { showImports(); p.onAddArticle?.(); },
          }] : []),
        ]}
      />
      <LazyDropdownMenu
        {...menuState("more")}
        align="end"
        label={s.more}
        trigger={(
          <IconButton label={s.more} title={s.more} aria-haspopup="menu"><EllipsisIcon /></IconButton>
        )}
        items={[
          { key: "select-all", label: s.selectAll, disabled: visibleIds.length === 0, onSelect: selectAll },
          ...newFolderItem(false),
          ...(ragdocOn ? [] : [{
            key: "connect",
            separatorBefore: true,
            label: s.connectRagdoc,
            onSelect: () => openSettingsAt("integrations"),
          }]),
        ]}
      />
    </SurfaceBar>
  );

  // Rien nulle part : ni liste ni rail, une seule invitation.
  const blank = !p.sourcesStatus && !text && !noteOpen && !naming
    && kept.length === 0 && archivedCount === 0 && collections.length === 0;
  const empty = p.sourcesStatus ? { title: p.sourcesStatus }
    : needle || type !== "all" ? { title: s.emptyMatch }
      : view === "attached" ? { title: s.emptyAttached, text: s.emptyAttachedText }
        : archivedView ? { title: s.emptyArchived }
          : view.startsWith("coll:") ? { title: s.emptyFolder, text: s.emptyFolderText }
            : { title: s.emptyTitle, text: s.emptyText };
  const passages = p.gbrain && canSearchRagdoc && p.gbrain.query.trim() === text ? p.gbrain : null;

  return (
    <div className="kbs" ref={panelRef} data-picking={selected.length > 0 || undefined}>
      {selected.length > 0 ? selectionBar : bar}
      {p.error && (
        <InlineNotice tone="error" className="kbs-error">
          <span>{p.error}</span>
          {p.onDismissError && (
            <IconButton size="s" label={t("kb.error-dismiss")} title={t("kb.error-dismiss")} onClick={p.onDismissError}>
              <XIcon />
            </IconButton>
          )}
        </InlineNotice>
      )}
      {blank ? (
        <EmptyState
          className="kbs-blank"
          title={s.emptyTitle}
          description={s.emptyText}
          actions={(
            <>
              <Button onClick={p.onAddFiles}>{t("kb.add-file")}</Button>
              <Button onClick={p.onAddFolder}>{t("kb.add-folder")}</Button>
              <Button onClick={() => setNoteOpen(true)}>{t("kb.add-note")}</Button>
            </>
          )}
        />
      ) : (
        <div className="kbs-body">
          <KbRail
            view={view}
            onView={show}
            counts={{ all: kept.length, attached: attachedCount, archived: archivedCount }}
            folders={folders}
            naming={naming}
            onNaming={setNaming}
            onCreate={p.onCreateCollection}
            onDrop={p.onTag && ((slug) => { file(dragRef.current, slug, false); dragRef.current = []; })}
          />
          <div className="kbs-list">
            {noteOpen && <NoteForm onSave={p.onAddNote} onClose={() => setNoteOpen(false)} />}
            {url && <ActionRow icon={<LinkIcon />} label={s.pinUrl} onClick={submit} />}
            {doi && <ActionRow icon={<PlusIcon />} label={s.importDoi} onClick={submit} />}
            {visible.map((row) => (
              <KbRowView
                key={row.id}
                row={row}
                selected={selected.includes(row.id)}
                attached={p.attached.includes(row.id)}
                full={p.fullContent.includes(row.id)}
                folders={collectionsOf(row.source).filter((slug) => `coll:${slug}` !== view).map(folderTitle)}
                menu={rowMenu(row)}
                onPick={(range) => pick(row.id, range)}
                onOpen={(event) => {
                  if (selected.length || event.shiftKey || event.metaKey || event.ctrlKey) pick(row.id, event.shiftKey);
                  else setReading({ target: { kind: "source", id: row.id } });
                }}
                onAttach={() => p.onToggle(row.id)}
                onDragStart={p.onTag && ((event) => {
                  dragRef.current = selected.includes(row.id) ? selected : [row.id];
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", row.id);
                })}
                onDragEnd={() => { dragRef.current = []; }}
              />
            ))}
            {canSearchRagdoc && !passages?.searching && !passages?.searched && (
              <ActionRow icon={<SearchIcon size={14} />} label={s.searchRagdoc(text)} onClick={submit} />
            )}
            {passages?.searching && (
              <p className="kbs-status" role="status"><Spinner size={12} aria-hidden="true" />{t("kb.gbrain-searching")}</p>
            )}
            {passages && !passages.searching && passages.results.map((result) => (
              <RowButton
                key={result.slug}
                className="kbs-action"
                title={result.snippet ?? result.slug}
                onClick={() => passages.onPin(result.slug)}
              >
                <span className="kbs-action-icon"><KindIcon kind="ragdoc" /></span>
                <span className="kbs-name">{result.title || result.slug}</span>
                <span className="kbs-age">{result.page ? s.page(result.page) : s.ragdoc}</span>
              </RowButton>
            ))}
            {passages?.error && <InlineNotice tone="error">{passages.error}</InlineNotice>}
            {passages?.searched && !passages.searching && !passages.error && passages.results.length === 0 && (
              <p className="kbs-status" role="status">{s.noPassage}</p>
            )}
            {visible.length === 0 && !url && !doi && !canSearchRagdoc && !noteOpen && (
              <EmptyState title={empty.title} description={empty.text} />
            )}
          </div>
        </div>
      )}
      <SurfaceFoot>
        <span className="doc-where">
          {/* Une adresse à épingler n'est pas un filtre qui n'aurait rien trouvé. */}
          {visible.length === inView.length || ((url || doi) && !visible.length)
            ? s.count(inView.length) : s.countOf(visible.length, inView.length)}
          {attachedCount > 0 && ` · ${s.joined(attachedCount, p.threadTitle ?? "")}`}
        </span>
      </SurfaceFoot>
      {undo}
    </div>
  );
}

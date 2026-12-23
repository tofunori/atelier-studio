// Lecteur d'une source. LECTURE SEULE : ouvrir ne fait entrer rien nulle part —
// épingler (dépôt) et joindre (base) restent des gestes distincts, à côté.
//
// Trois cibles, une seule vue : une page du dépôt Ragdoc ou gbrain (par slug),
// ou une source de la base (par id). Ce qu'il montre est le texte STOCKÉ, celui
// qui part réellement dans le contexte — pas le fichier sur le disque. L'écart
// entre les deux est la raison d'être de ce lecteur : un CSV de 68 ko y entre
// sous forme de profil de 2 ko, et le pied le dit.
//
// Son anatomie est celle d'un document : la barre commune (SurfaceBar), la page,
// puis un pied qui dit d'où vient le texte et ce qu'il pèse dans le contexte.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeftIcon, CodeIcon, CopyIcon, PinIcon, TableOfContentsIcon, TextIcon, TypeIcon, XIcon,
} from "lucide-react";
import { clearDocumentHighlights, findDocumentRanges, highlightDocumentRanges } from "../../lib/documentSearch";
import { t } from "../../lib/i18n";
import { useIntegrations } from "../../lib/integrations";
import { splitFrontMatter } from "../../lib/mineruTables";
import { openSettingsAt } from "../../lib/openSettings";
import { shortcutLabel } from "../../lib/shortcutLabel";
import { wsSend } from "../../lib/wsBus";
import { FilePath } from "../FilePath";
import { ArrowDownIcon, ArrowUpIcon, SearchIcon } from "../icons";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/Popover";
import { RowButton } from "../ui/RowButton";
import { SearchField } from "../ui/SearchField";
import { SegmentedControl } from "../ui/SegmentedControl";
import { BarGap, SurfaceBar, SurfaceFoot } from "../ui/SurfaceBar";
import { ArticleSource, ArticleText } from "./ArticleText";
import { strings } from "./knowledgeModel";
import { useMdPlugins } from "./md";
import "./SourceReader.css";

/** Page du dépôt, ou source de la base. */
export type ReaderTarget =
  | { kind: "gbrain"; slug: string }
  | { kind: "ragdoc"; slug: string }
  | { kind: "source"; id: string };

export type FolderFile = { rel: string; chars: number };

type Heading = { id: string; title: string; level: number };

type ReaderState =
  | { phase: "loading" }
  /** Ragdoc ou gbrain non configuré : rien n'est demandé, une ligne le dit. */
  | { phase: "off"; message: string }
  | { phase: "error"; message: string }
  | { phase: "ready"; markdown: string; chars: number; title: string; kind: string; origin: string;
      files: FolderFile[] };

/** Sans réponse au bout de ce délai, le lecteur le dit au lieu d'attendre. */
const TIMEOUT_MS = 135_000;

/** Ce qu'on demande au serveur pour chaque cible, et l'événement qui répond. */
const REQUESTS = {
  ragdoc: { type: "kbRagdocPage", reply: "ragdoc-page" },
  gbrain: { type: "kbGbrainPage", reply: "gbrain-page" },
  source: { type: "kbSourceText", reply: "source-text" },
} as const;

const targetKey = (target: ReaderTarget) => (target.kind === "source" ? target.id : target.slug);

export default function SourceReader(p: {
  target: ReaderTarget;
  /** Où ramène le bouton de retour. */
  backLabel: string;
  onClose: () => void;
  /** Dépôt : faire entrer la page dans la base. */
  onPin?: (slug: string) => void;
  /** Base : joindre tout le texte de cette source, ou ses passages utiles. */
  onToggleFull?: (id: string) => void;
  full?: boolean;
  /** Citation à montrer et surligner dès que le texte rendu arrive (carte
   *  passage du chat) ; ignorée en vue « Source » et pour un dossier. */
  highlightQuote?: string;
}) {
  const s = strings();
  const { target } = p;
  const key = targetKey(target);
  const [state, setState] = useState<ReaderState>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<"text" | "source">("text");
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const [matchCount, setMatchCount] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<HTMLElement | null>(null);
  const plugins = useMdPlugins();

  // La rangée qui ouvre le lecteur disparaît avec la liste, et le focus avec
  // elle : le lecteur le reprend, pour que ⌘F et les flèches y répondent. Un
  // message en cours d'écriture, lui, garde le sien.
  useEffect(() => {
    if (document.activeElement === document.body) rootRef.current?.focus({ preventScroll: true });
  }, []);

  // Une page du dépôt exige son intégration (Réglages › Intégrations) : sans
  // elle, aucune demande ne part. Une source de la base locale se lit toujours.
  const integrations = useIntegrations().effective;
  const off = target.kind === "ragdoc" ? !integrations.ragdoc
    : target.kind === "gbrain" ? integrations.gbrain === null : false;

  useEffect(() => {
    if (off) {
      setState({ phase: "off", message: t(target.kind === "ragdoc" ? "kb.ragdoc-off" : "kb.gbrain-off") });
      return;
    }
    setState({ phase: "loading" });
    setView("text");
    setQuery("");
    setMatchIndex(0);
    const request = REQUESTS[target.kind];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onReply = (event: Event) => {
      const reply = (event as CustomEvent).detail as Record<string, unknown> | undefined;
      if (!reply || String((target.kind === "source" ? reply.id : reply.slug) ?? "") !== key) return;
      clearTimeout(timer);
      if (reply.error) {
        setState({ phase: "error", message: String(reply.error) });
        return;
      }
      setState({
        phase: "ready",
        markdown: String(reply.markdown ?? reply.text ?? ""),
        chars: Number(reply.chars ?? 0),
        title: String(reply.title ?? ""),
        kind: String(reply.kind ?? ""),
        origin: String(reply.origin ?? ""),
        files: Array.isArray(reply.files) ? (reply.files as FolderFile[]) : [],
      });
    };
    window.addEventListener(request.reply, onReply);
    const sent = wsSend(target.kind === "source" ? { type: request.type, id: key } : { type: request.type, slug: key });
    if (sent) timer = setTimeout(() => setState({ phase: "error", message: strings().noAnswer }), TIMEOUT_MS);
    else setState({ phase: "error", message: t("common.offline") });
    return () => {
      clearTimeout(timer);
      window.removeEventListener(request.reply, onReply);
    };
  }, [target.kind, key, attempt, off]);

  const ready = state.phase === "ready" ? state : null;
  const page = useMemo(() => (ready ? splitFrontMatter(ready.markdown) : null), [ready]);
  const isFolder = ready?.kind === "folder";
  // Un dossier n'a ni source à montrer ni texte à parcourir : il a des fichiers.
  const isText = ready !== null && !isFolder;
  const title = page?.meta.title || ready?.title || key;
  const origin = page?.meta.origin || ready?.origin || "";
  const facts = page
    ? [page.meta.year, page.meta.journal, page.meta.doi, page.meta.converter && s.convertedBy(page.meta.converter)].filter(Boolean)
    : [];
  // Le titre dit déjà le fichier : le pied le situe, avec son dossier.
  const where = /^https?:/i.test(origin) ? origin
    : origin.split("/").slice(-2).join("/") || (target.kind === "source" ? "" : target.slug);

  useEffect(() => {
    const root = docRef.current;
    if (!root || !ready) {
      setHeadings([]);
      return;
    }
    const found = Array.from(root.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6"));
    const top = Math.min(...found.map((heading) => Number(heading.tagName[1])));
    found.forEach((heading, index) => { heading.id = `reader-section-${index}`; });
    setHeadings(found.map((heading) => ({
      id: heading.id, title: heading.textContent || "", level: Number(heading.tagName[1]) - top,
    })));
  }, [ready, view, plugins]);

  const positionKey = `atelier.reader.position:${target.kind}:${key}:${view === "text" ? "rendu" : "source"}`;
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !ready) return;
    if (document.activeElement === rootRef.current) scroller.focus({ preventScroll: true });
    try { scroller.scrollTop = Number(localStorage.getItem(positionKey) || 0); } catch { /* stockage privé */ }
    return () => {
      try { localStorage.setItem(positionKey, String(scroller.scrollTop)); } catch { /* stockage privé */ }
    };
  }, [positionKey, ready]);

  useEffect(() => {
    const root = docRef.current;
    if (!root || !isText || view !== "text") return;
    clearDocumentHighlights(root, "reader-quote");
    const range = p.highlightQuote ? findDocumentRanges(root, p.highlightQuote, 1)[0] : undefined;
    if (!range) return;
    const passage = range.startContainer.parentElement;
    highlightDocumentRanges(root, "reader-quote", [range]);
    passage?.scrollIntoView?.({ block: "center" });
    return () => clearDocumentHighlights(root, "reader-quote");
  }, [p.highlightQuote, ready, isText, view, plugins]);

  useEffect(() => {
    const root = docRef.current;
    if (!root) {
      setMatchCount(0);
      return;
    }
    clearDocumentHighlights(root, "reader-search");
    const ranges = searchOpen ? findDocumentRanges(root, query) : [];
    setMatchCount(ranges.length);
    const active = ranges.length ? ranges[matchIndex % ranges.length] : undefined;
    const passage = active?.startContainer.parentElement;
    highlightDocumentRanges(root, "reader-search", active ? [active] : []);
    passage?.scrollIntoView?.({ block: "center" });
    return () => clearDocumentHighlights(root, "reader-search");
  }, [query, matchIndex, searchOpen, ready, view, plugins]);

  const step = (by: number) => setMatchIndex((index) => (matchCount ? (index + matchCount + by) % matchCount : 0));

  function openSearch() {
    setSearchOpen(true);
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  function closeSearch() {
    setSearchOpen(false);
    scrollRef.current?.focus();
  }

  function goTo(heading: Heading) {
    docRef.current?.querySelector(`#${heading.id}`)?.scrollIntoView?.({ block: "start" });
    setOutlineOpen(false);
  }

  return (
    <div
      ref={rootRef}
      className="kbr"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (isText && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
          event.preventDefault();
          openSearch();
        }
        if (event.key === "Escape" && searchOpen) closeSearch();
      }}
    >
      <SurfaceBar data-finding={searchOpen || undefined}>
        <IconButton label={p.backLabel} title={p.backLabel} onClick={p.onClose}><ChevronLeftIcon /></IconButton>
        {searchOpen ? (
          <div className="kbr-find" role="search">
            <SearchField
              ref={inputRef}
              aria-label={s.find}
              placeholder={s.findHint}
              value={query}
              onChange={(event) => { setQuery(event.target.value); setMatchIndex(0); }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                step(event.shiftKey ? -1 : 1);
              }}
            />
            <span className="doc-count" role="status">
              {matchCount ? `${(matchIndex % matchCount) + 1}/${matchCount}` : query.trim() ? s.findNone : ""}
            </span>
            <IconButton label={s.findPrevious} title={s.findPrevious} disabled={!matchCount} onClick={() => step(-1)}><ArrowUpIcon /></IconButton>
            <IconButton label={s.findNext} title={s.findNext} disabled={!matchCount} onClick={() => step(1)}><ArrowDownIcon /></IconButton>
            <IconButton label={s.findClose} title={s.findClose} onClick={closeSearch}><XIcon /></IconButton>
          </div>
        ) : <span className="bar-title" title={title}>{title}</span>}
        <BarGap />
        <div className="doc-group kbr-tools">
          {isText && !searchOpen && (
            <IconButton label={s.find} title={`${s.find} (${shortcutLabel("mod+F")})`} onClick={openSearch}><SearchIcon /></IconButton>
          )}
          {isText && view === "text" && headings.length > 0 && (
            <Popover open={outlineOpen} onOpenChange={setOutlineOpen}>
              <PopoverTrigger render={<IconButton label={s.outline} title={s.outline}><TableOfContentsIcon /></IconButton>} />
              <PopoverContent align="end" plain className="kbr-outline">
                <nav aria-label={s.outlineOf}>
                  {headings.map((heading) => (
                    <RowButton key={heading.id} data-level={Math.min(heading.level, 3)} onClick={() => goTo(heading)}>
                      {heading.title}
                    </RowButton>
                  ))}
                </nav>
              </PopoverContent>
            </Popover>
          )}
          {isText && (
            <SegmentedControl
              className="doc-seg"
              label={s.views}
              value={view}
              onChange={(next) => setView(next as typeof view)}
              options={[
                { value: "text", ariaLabel: s.renderedHint, title: s.renderedHint, label: <><TypeIcon /><span className="mode-label">{s.rendered}</span></> },
                { value: "source", ariaLabel: s.sourceHint, title: s.sourceHint, label: <><CodeIcon /><span className="mode-label">{s.source}</span></> },
              ]}
            />
          )}
          {/* Ce qui part de cette source dans le contexte se règle ici, en la
              lisant, et pas au fond d'un menu. */}
          {target.kind === "source" && p.onToggleFull && (
            <Button variant="ghost" aria-pressed={Boolean(p.full)} title={s.wholeTextHint} onClick={() => p.onToggleFull?.(key)}>
              <TextIcon /><span className="bar-name">{s.wholeText}</span>
            </Button>
          )}
          {target.kind !== "source" && p.onPin && (
            <Button variant="ghost" title={s.pinPage} onClick={() => p.onPin?.(key)}>
              <PinIcon /><span className="bar-name">{s.pinPage}</span>
            </Button>
          )}
          {ready && (
            <IconButton label={s.copy} title={s.copy} onClick={() => { void navigator.clipboard?.writeText(ready.markdown); }}>
              <CopyIcon />
            </IconButton>
          )}
        </div>
      </SurfaceBar>

      {state.phase !== "ready" ? (
        <div className="kbr-state" role="status">
          {state.phase === "loading" && <EmptyState title={s.reading} />}
          {state.phase === "off" && (
            <EmptyState
              title={state.message}
              actions={<Button onClick={() => openSettingsAt("integrations")}>{s.openIntegrations}</Button>}
            />
          )}
          {state.phase === "error" && (
            <EmptyState
              title={s.unreadable}
              description={state.message}
              actions={<Button onClick={() => setAttempt((n) => n + 1)}>{s.retry}</Button>}
            />
          )}
        </div>
      ) : (
        <div className="kbr-scroll" ref={scrollRef} tabIndex={-1}>
          <article className="kbr-page">
            {(page?.meta.authors || facts.length > 0) && (
              <header className="kbr-head">
                <h2>{title}</h2>
                {page?.meta.authors && <p>{page.meta.authors}</p>}
                {facts.length > 0 && <p className="kbr-facts">{facts.join(" · ")}</p>}
              </header>
            )}
            {isFolder ? (
              // Cent mille caractères collés bout à bout ne se lisent pas : un
              // dossier se parcourt par ses fichiers.
              state.files.map((file) => (
                <div className="kbr-file" key={file.rel}>
                  <FilePath path={file.rel} />
                  <span>{s.chars(file.chars)}</span>
                </div>
              ))
            ) : view === "text" ? (
              <ArticleText text={page?.body ?? ""} ref={(node) => { docRef.current = node; }} />
            ) : (
              <ArticleSource text={state.markdown} ref={(node) => { docRef.current = node; }} />
            )}
          </article>
        </div>
      )}

      <SurfaceFoot>
        <span className="doc-where" title={origin || undefined}>{where}</span>
        <BarGap />
        {isFolder && <span>{s.files(ready.files.length)}</span>}
        {ready && <span>{s.charsInContext(ready.chars)}</span>}
      </SurfaceFoot>
    </div>
  );
}

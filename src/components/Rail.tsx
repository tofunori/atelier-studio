import { isDiscussionContext } from "../lib/discussions";
import { Fragment, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { formatPercent } from "../lib/formatNumber";
import { t } from "../lib/i18n";
import { shortcutLabel } from "../lib/shortcutLabel";
import { projectName } from "../lib/projectsHome";
import { ChatsIcon, PlusIcon, SettingsIcon, SidebarIcon, MoreIcon } from "./icons";
import { ProjIcon } from "./sidebar/projectIcons";
import { AllProjectsGlyph } from "./sidebar/AllProjectsGlyph";
import { ProjectStyleMenu } from "./sidebar/ProjectStyleMenuLazy";
import type { ViewId } from "../lib/settings";
import { IconButton } from "./ui/IconButton";
import { RowButton } from "./ui";
import { Tooltip } from "./ui/Tooltip";
import { LazyDropdownMenu } from "./ui/LazyDropdownMenu";
import type { RailFavoritesProps } from "./sidebar/RailFavorites";
import { RailSignalMark } from "./RailSignalMark";
import { signalLabel } from "../lib/railSignalLabel";
import type { RailInboxProps } from "./RailInbox";
import type { RailSignal } from "../lib/railSignals";
import { LazyBoundary, lazyWithRetry } from "./LazyBoundary";
import { articleImportSnapshot, subscribeArticleImport } from "../lib/articleImports";
import { useIntegrations } from "../lib/integrations";
import { readUsageSnapshot, subscribeUsage, worstDetailOf } from "../lib/usageSummary";
import type { Thread } from "../lib/ws";
import { RailProjectThreads } from "./sidebar/RailProjectThreads";
import { railProjectThreads } from "../lib/railProjectThreads";
import { strongest } from "../lib/railSignals";
import { FolderPlus, MessageSquarePlus, PanelLeft } from "lucide-react";

// Hors de l'entrée (budget JS plein) : la boîte se charge au démarrage, la
// zone d'activité seulement quand une conversion existe.
const RailInbox = lazyWithRetry(() => import("./RailInbox"));
const RailActivity = lazyWithRetry(() => import("./RailActivity"));
// les favoris attendent de toute façon la liste des fils (WebSocket)
const RailFavorites = lazyWithRetry(() => import("./sidebar/RailFavorites"));

export type ProjMeta = {
  color?: string;
  /** icône (« icon:… ») ou initiales de la puce ; plus jamais le nom */
  label?: string;
  /** nom d'affichage choisi (le dossier sur le disque garde le sien) */
  name?: string;
  /** dernière ouverture dans Atelier (ms) — ordre de l'écran des projets */
  openedAt?: number;
  /** échéance affichée sur la carte du projet */
  due?: import("../lib/projectsHome").ProjectDue;
  /** revue visée, quand la source LaTeX ne la dit pas */
  journal?: string;
};

/** Signaux agrégés par App (lib/railSignals) : le rail ne fait que les montrer. */
export type RailSignals = {
  /** signal le plus fort de chaque projet */
  projects: Record<string, RailSignal>;
  /** une ligne par fil qui demande quelque chose, pour l'infobulle du projet */
  notes: Record<string, string[]>;
  /** fils de Discussions libres qui demandent un geste */
  discussions: number;
};

// La conversion d'article reste dans la zone du bas ; les agents se lisent
// désormais sur le coin de leur projet.
const NO_AGENTS = new Set<string>();

// fiche « Surlignés » (lot 2) : photographie autonome — cf. sidecar/highlights.mjs
export type HighlightEntry = {
  id: string;
  text: string;
  context: string;
  kind: "hl" | "ul";
  projectRoot: string;
  projectName: string;
  threadId: string;
  threadTitle: string;
  provider: string;
  createdAt: string;
};

export function projInitial(root: string, meta?: ProjMeta) {
  // les labels « icon:* » sont des icônes (rendues à part) — jamais du texte
  if (meta?.label && !meta.label.startsWith("icon:")) return meta.label.slice(0, 2);
  return projectName(root, meta).charAt(0).toUpperCase() || "?";
}

type RailProjectsProps = {
  projects: string[];
  meta: Record<string, ProjMeta>;
  /** projet affiché dans le chat (null : une autre vue, un favori) */
  activeRoot: string | null;
  signals?: RailSignals;
  running: Set<string>;
  compact: boolean;
  onSelectProject: (root: string) => void;
  onSelectView: (view: ViewId) => void;
  onExpand: () => void;
  onAddProject: () => void;
  onReorder: (from: string, to: string) => void;
  onMenu: (root: string, y: number) => void;
  /** ce qui suit la puce d'un projet (fils récents du projet actif) */
  after?: (root: string) => ReactNode;
  /** coin d'une puce dont une partie des fils est déjà montrée dessous */
  signalOverride?: { root: string; signal: RailSignal | null };
};

/** Puces de projets : signal au coin, glisser pour réordonner, clic droit
 * pour le style. */
function RailProjects(p: RailProjectsProps) {
  const [dragRoot, setDragRoot] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
  return (
    <div className="rail-projects" role="group" aria-label={t("sidebar.projects")}>
      {p.projects.map((root) => {
        const m = p.meta[root];
        const active = root === p.activeRoot;
        // l'ancien point « agent au travail » reste la source quand App ne
        // fournit pas encore de signaux (tests, bancs)
        const signal = p.signalOverride?.root === root ? p.signalOverride.signal
          : p.signals ? p.signals.projects[root] ?? null : (p.running.has(root) ? "run" : null);
        const name = projectName(root, m);
        const notes = p.signals?.notes[root] ?? [];
        const tip = [name, ...(notes.length ? notes : signal ? [signalLabel(signal)] : [])];
        return (
          <Fragment key={root}>
          <Tooltip placement="right"
            label={<span className="rail-tip">{tip.map((line) => <span key={line}>{line}</span>)}</span>}>
          <RowButton
            className={`rail-proj ${m?.color ? "tinted" : ""} ${active ? "on" : ""} ${dragOver === root && dragRoot !== root ? "drag-over" : ""}`}
            style={{ "--proj-c": m?.color ?? "transparent" } as React.CSSProperties}
            aria-current={active ? "page" : undefined}
            aria-label={signal ? `${name} · ${signalLabel(signal)}` : name}
            data-signal={signal ?? undefined}
            draggable
            onDragStart={(e) => {
              setDragRoot(root);
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(e) => {
              if (!dragRoot || dragRoot === root) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              setDragOver(root);
            }}
            onDragLeave={() => setDragOver((v) => (v === root ? null : v))}
            onDrop={(e) => {
              e.preventDefault();
              if (dragRoot && dragRoot !== root) p.onReorder(dragRoot, root);
              setDragRoot(null);
              setDragOver(null);
            }}
            onDragEnd={() => { setDragRoot(null); setDragOver(null); }}
            onClick={() => p.onSelectProject(root)}
            /* double-clic : bascule le panneau fixe — en compact, l'ouvre sur
               les chats du projet (remplace l'ancien flyout) ; sinon le replie */
            onDoubleClick={() => {
              if (p.compact) p.onSelectView("chats");
              p.onExpand();
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              p.onMenu(root, e.clientY);
            }}
          >
            {m?.label?.startsWith("icon:") ? <ProjIcon name={m.label.slice(5)} size={18} /> : projInitial(root, m)}
            <RailSignalMark signal={signal} />
          </RowButton>
          </Tooltip>
          {p.after?.(root)}
          </Fragment>
        );
      })}
      <Tooltip label={t("action.add-project")} placement="right">
        <IconButton className="rail-btn rail-add-project" label={t("action.add-project")} onClick={p.onAddProject}>
          <PlusIcon size={19} />
        </IconButton>
      </Tooltip>
    </div>
  );
}

/** Discussions libres, avec le nombre de fils qui demandent un geste. */
function RailDiscussions({ active, count, onOpen }: { active: boolean; count: number; onOpen: () => void }) {
  const label = count > 0 ? t("rail.discussions-count", { n: count }) : t("discussions.title");
  return (
    <div className="rail-views" role="group" aria-label={t("discussions.title")}>
      <Tooltip label={label} placement="right">
        <IconButton className={`rail-view ${active ? "on" : ""}`}
          aria-current={active ? "page" : undefined}
          label={label}
          onClick={onOpen}>
          <ChatsIcon size={19} />
          {count > 0 && <span className="rail-count" aria-hidden="true">{count > 9 ? "9+" : count}</span>}
        </IconButton>
      </Tooltip>
    </div>
  );
}

/** Jauge du quota au-dessus des Réglages (2026-11-12) : dans la colonne
 * dépliée, l'usage a sa ligne en bas ; replié, il n'était qu'une entrée du
 * menu de l'engrenage. Un trait vertical qui se remplit, plus ambre passé
 * 80 % ; rien tant qu'aucun fournisseur n'a donné de limite. */
function RailUsage() {
  const detail = worstDetailOf(useSyncExternalStore(subscribeUsage, readUsageSnapshot));
  if (!detail) return null;
  const pct = Math.max(0, Math.min(100, detail.pct));
  const label = `${t("usage.title")} · ${detail.name} ${formatPercent(pct)}`;
  return (
    <Tooltip label={label} placement="right">
      <RowButton className={`rail-usage ${pct >= 80 ? "high" : ""}`} aria-label={label}
        onClick={() => window.dispatchEvent(new CustomEvent("usage-toggle"))}>
        <span className="rail-usage-track" aria-hidden="true">
          <i style={{ transform: `translateY(${100 - Math.max(8, pct)}%)` }} />
        </span>
      </RowButton>
    </Tooltip>
  );
}

/** Zone épinglée : tâches de fond (conversions) puis Réglages, toujours
 * visibles en bas, jamais scrollés. */
function RailPinned(p: { meta: Record<string, ProjMeta>; onSelectProject: (root: string) => void; onSettings: () => void }) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const articleJobs = useSyncExternalStore(subscribeArticleImport, articleImportSnapshot).jobs.length;
  const ragdocOn = useIntegrations().effective.ragdoc;
  return (
    <div className="rail-pinned">
      <RailUsage />
      {ragdocOn && articleJobs > 0 && (
        <LazyBoundary fallback={null}>
          <RailActivity running={NO_AGENTS} meta={p.meta} onSelectProject={p.onSelectProject} />
        </LazyBoundary>
      )}
      <LazyDropdownMenu open={settingsOpen} onOpenChange={setSettingsOpen} side="right"
        trigger={<IconButton className="rail-btn" label={t("action.settings")}><SettingsIcon size={19} /></IconButton>}
        items={[
          { key: "settings", label: t("action.settings"), onSelect: p.onSettings },
          { key: "usage", label: t("usage.title"), onSelect: () => window.dispatchEvent(new CustomEvent("usage-toggle")) },
        ]} />
    </div>
  );
}

export default function Rail(p: {
  favorites?: RailFavoritesProps;
  signals?: RailSignals;
  inbox?: RailInboxProps;
  /** tous les fils (WebSocket) : ceux du projet actif passent sous sa puce */
  threads?: Thread[];
  /** fil affiché dans le chat */
  activeId?: string | null;
  projects: string[];
  activeProject: string | null;
  meta: Record<string, ProjMeta>;
  running: Set<string>;
  activeView: ViewId;
  compact: boolean;
  onNewChat: () => void;
  onDiscussions?: () => void;
  onSelectView: (view: ViewId) => void;
  onSelectProject: (root: string) => void;
  onAddProject: () => void;
  /** accueil des projets (⇧⌘P) */
  onAllProjects?: () => void;
  onExpand: () => void;
  onSettings: () => void;
  onProjectSettings?: (root: string) => void;
  onSetMeta: (root: string, meta: ProjMeta) => void;
  onRemoveProject: (root: string) => void;
  onReorder: (from: string, to: string) => void;
}) {
  const [actionsOpen, setActionsOpen] = useState(false);
  const [menu, setMenu] = useState<{ root: string; y: number } | null>(null);
  // menu du vide : clic droit sous les projets (y du clic, ancre invisible)
  const [voidMenu, setVoidMenu] = useState<number | null>(null);
  const threadsRoot = p.threads && p.favorites && p.activeProject && p.projects.includes(p.activeProject)
    ? p.activeProject : null;
  const threadRows = threadsRoot ? railProjectThreads(p.threads!, threadsRoot, {
    activeId: p.activeId, pinned: new Set(p.favorites?.threads.map(th => th.id)),
  }) : [];
  // Les fils montrés sous la puce portent leur signal : la puce ne garde que
  // celui des fils qui n'y sont pas (sinon deux anneaux tournent à 8 px).
  const shownIds = new Set(threadRows.flatMap(row => [row.thread.id, ...row.children.map(child => child.id)]));
  const signalOverride = threadsRoot && threadRows.length && p.signals ? {
    root: threadsRoot,
    signal: strongest((p.threads ?? []).filter(th => th.projectRoot === threadsRoot && !shownIds.has(th.id))
      .map(th => p.favorites?.signals?.[th.id])),
  } : undefined;
  // Le vide (2026-11-12) : double-clic déplie la colonne, clic droit ouvre
  // Nouveau chat / Ajouter un projet. Seulement sur le fond, jamais sur un
  // bouton, et sans rien dessiner : le geste reste à portée sans un pixel.
  const isVoid = (e: MouseEvent) => e.target instanceof HTMLElement && e.target.matches(".rail, .rail-scroll, .rail-projects, .rail-threads, .rail-subthreads, .rail-pinned");

  const favoriteActive = p.activeView === "chats" && Boolean(
    p.favorites?.threads.some(th => th.id === p.favorites?.activeId),
  );

  return (
    <nav className="rail rail-clean" aria-label={t("rail.nav")}
      onDoubleClick={e => { if (isVoid(e)) p.onExpand(); }}
      onContextMenu={e => {
        if (!isVoid(e)) return;
        e.preventDefault();
        const top = e.currentTarget.getBoundingClientRect().top;
        setVoidMenu(e.clientY - top);
      }}>
      <div className="rail-scroll">
        <div className="rail-top" role="group" aria-label={t("rail.commands")}>
          <Tooltip label={p.compact ? t("action.expand-sidebar") : t("action.collapse-sidebar")} placement="right">
            <IconButton className="rail-btn"
              aria-expanded={!p.compact}
              label={p.compact ? t("action.expand-sidebar") : t("action.collapse-sidebar")} onClick={p.onExpand}>
              <SidebarIcon size={19} />
            </IconButton>
          </Tooltip>
          {p.inbox && (
            <LazyBoundary fallback={<span className="rail-btn" aria-hidden="true" />}>
              <RailInbox {...p.inbox} />
            </LazyBoundary>
          )}
          {p.onAllProjects && (
            <Tooltip label={`${t("projects.all")} (${shortcutLabel("mod+shift+P")})`} placement="right">
              <IconButton className="rail-btn rail-all-projects" label={t("projects.all")} onClick={p.onAllProjects}>
                <AllProjectsGlyph size={19} />
              </IconButton>
            </Tooltip>
          )}
          <LazyDropdownMenu open={actionsOpen} onOpenChange={setActionsOpen} side="right"
            trigger={<IconButton className="rail-btn" label={t("rail.more")} aria-haspopup="menu"><MoreIcon /></IconButton>}
            items={[
              { key: "new", label: t("action.new-chat"), onSelect: p.onNewChat },
              { key: "automations", label: t("automations.title"), onSelect: () => p.onSelectView("automations") },
              { key: "highlights", label: t("view.highlights"), onSelect: () => p.onSelectView("highlights") },
            ]} />
        </div>
        <RailDiscussions
          active={p.activeView === "chats" && !favoriteActive && isDiscussionContext(p.activeProject)}
          count={p.signals?.discussions ?? 0}
          onOpen={() => p.onDiscussions ? p.onDiscussions() : p.onSelectView("chats")}
        />
        {p.favorites && p.favorites.threads.length > 0 && (
          <LazyBoundary fallback={<div className="rail-favorites" />}>
            <RailFavorites {...p.favorites} activeId={p.activeView === "chats" ? p.favorites.activeId : null} />
          </LazyBoundary>
        )}
        <div className="rail-sep" aria-hidden="true" />
        <RailProjects
          projects={p.projects}
          meta={p.meta}
          activeRoot={p.activeView === "chats" && !favoriteActive ? p.activeProject : null}
          signals={p.signals}
          running={p.running}
          compact={p.compact}
          onSelectProject={p.onSelectProject}
          onSelectView={p.onSelectView}
          onExpand={p.onExpand}
          onAddProject={p.onAddProject}
          onReorder={p.onReorder}
          onMenu={(root, y) => setMenu({ root, y })}
          signalOverride={signalOverride}
          after={root => root === threadsRoot && p.favorites ? (
            <RailProjectThreads root={root} rows={threadRows}
              activeId={p.activeView === "chats" ? p.activeId ?? null : null}
              signals={p.favorites.signals}
              seals={p.favorites.seals}
              onOpen={p.favorites.onOpen}
              onExpand={p.onExpand} />
          ) : null}
        />
      </div>{/* fin rail-scroll */}
      <LazyDropdownMenu open={voidMenu != null} onOpenChange={open => { if (!open) setVoidMenu(null); }}
        side="right" align="start" label={t("rail.bar-actions")}
        trigger={<RowButton className="rail-void-anchor" tabIndex={-1} aria-label={t("rail.bar-actions")}
          style={{ top: voidMenu ?? 0 }} />}
        items={[
          { key: "new", label: <span className="rail-void-item"><MessageSquarePlus size={14} aria-hidden="true" />{t("action.new-chat")}</span>, onSelect: p.onNewChat },
          { key: "project", label: <span className="rail-void-item"><FolderPlus size={14} aria-hidden="true" />{t("action.add-project")}</span>, onSelect: p.onAddProject },
          { key: "expand", separatorBefore: true, onSelect: p.onExpand,
            label: <span className="rail-void-item"><PanelLeft size={14} aria-hidden="true" />{t("rail.expand")}<kbd className="rail-void-kbd">{shortcutLabel("mod+\\")}</kbd></span> },
        ]} />
      <RailPinned meta={p.meta} onSelectProject={p.onSelectProject} onSettings={p.onSettings} />
      {menu && (
        <ProjectStyleMenu
          key={menu.root}
          root={menu.root}
          meta={p.meta[menu.root]}
          onSetMeta={p.onSetMeta}
          onProjectSettings={p.onProjectSettings}
          onRemove={p.onRemoveProject}
          onClose={() => setMenu(null)}
          anchor={{ x: 56, y: menu.y }}
        />
      )}
    </nav>
  );
}

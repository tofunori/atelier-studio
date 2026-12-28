// Colonne de gauche (« Sommaire », 2026-12-28) : une seule liste, les chats
// sous leur projet. En haut, ce qu'on fait ; au milieu, où l'on travaille ; en
// bas, les réglages. La même colonne sert ouverte, repliée en icônes et
// déployée au survol : elle ne sait pas laquelle, WorkspaceShell le dit par
// `data-side` et sideColumn.css fait le reste.
import { Fragment, lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { FolderPlusIcon, PanelLeftIcon, PlusIcon, SquarePenIcon } from "lucide-react";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { isDiscussionContext } from "../lib/discussions";
import { t } from "../lib/i18n";
import type { ProjMeta } from "../lib/projectMeta";
import { projectName } from "../lib/projectsHome";
import { projectSymbols } from "../lib/projectSymbol";
import { strongest, type RailSignal } from "../lib/railSignalLabel";
import type { RailSignalSummary } from "../lib/railSignals";
import type { ViewId } from "../lib/settings";
import { shortcutLabel } from "../lib/shortcutLabel";
import { conversationFamilies, delegatedState, linkedConversations, type DelegatedState } from "../lib/threadLinks";
import type { Thread } from "../lib/ws";
import { LazyBoundary } from "./LazyBoundary";
import type { RailInboxProps } from "./RailInbox";
import { RailSignalMark } from "./RailSignalMark";
import { chatSealFor, type ChatSealId } from "./sidebar/ChatSeal";
import { ProjectRow } from "./sidebar/ProjectRow";
import { ProjectStyleMenu } from "./sidebar/ProjectStyleMenuLazy";
import type { ResumeProvider } from "./sidebar/ResumePopover";
import { SideFoot } from "./sidebar/SideFoot";
import { SideNav } from "./sidebar/SideNav";
import { deriveSideColumn, DISCUSSIONS, groupKeyOf, threadRoot, type SideGroup } from "./sidebar/sideColumnModel";
import { threadMenuItems } from "./sidebar/threadMenu";
import { ThreadRow } from "./sidebar/ThreadRow";
import { rawThreadTitle, threadTitle } from "./sidebar/threadTitle";
import { useRowDrag } from "./sidebar/useRowDrag";
import { useSideGroups } from "./sidebar/useSideGroups";
import { useThreadSelection } from "./sidebar/useThreadSelection";
import { IconButton, RowButton, SearchField } from "./ui";
import { LazyDropdownMenu, type LazyDropdownMenuItem } from "./ui/LazyDropdownMenu";
import "./sidebar/sideColumn.css";

const GitHubSync = lazy(() => import("./github/GitHubSync"));
const ResumePopover = lazy(() => import("./sidebar/ResumePopover"));

/** Vue ouverte à la place des projets (Surlignés, Automatisations). Les
 *  rangées du haut ne bougent pas ; la recherche ne cherche que dans la vue. */
export type SideView = {
  id: string;
  searchLabel: string;
  render: (query: string) => ReactNode;
};

export type SideActions = {
  /** ouvre un chat, de n'importe quel projet */
  openThread: (threadId: string, projectRoot: string) => void;
  openProject: (root: string) => void;
  openDiscussions: () => void;
  projectHome: (root: string) => void;
  /** nouveau chat dans ce projet ; vide : discussion libre */
  newChatIn: (projectRoot: string) => void;
  newChat: () => void;
  selectView: (view: ViewId) => void;
  allProjects: () => void;
  openFolder: () => void;
  newProject: () => void;
  renameProject: (root: string, name: string) => void;
  setProjectMeta: (root: string, meta: ProjMeta) => void;
  projectSettings: (root: string) => void;
  removeProject: (root: string) => void;
  reorderProjects: (from: string, to: string) => void;
  toggleFavorite: (threadId: string) => void;
  reorderFavorites: (from: string, to: string) => void;
  setSeal: (threadId: string, seal: ChatSealId) => void;
  renameThread: (threadId: string, title: string) => void;
  deleteThread: (threadId: string) => void;
  continueWith: (thread: Thread, provider: string) => void;
  unlink: (childThreadId: string) => void;
  importSession: (provider: ResumeProvider, sessionId: string, title: string, projectRoot?: string) => void;
  toggleSide: () => void;
  settings: () => void;
};

export type SidebarProps = {
  projects: string[];
  projMeta: Record<string, ProjMeta>;
  threads: Thread[];
  unread: Set<string>;
  /** null tant que leur calcul charge : la colonne montre alors l'essentiel */
  signals: RailSignalSummary | null;
  inbox: RailInboxProps;
  heartbeatThreadIds?: Set<string>;
  favorites: string[];
  chatSeals?: Record<string, string>;
  threadOrder: "recent" | "manual";
  activeProject: string | null;
  activeId: string | null;
  activeView: ViewId;
  view?: SideView;
  linkProviders: readonly { id: string; label: string }[];
  /** identité stable (useStableActions) : la colonne ne suit pas le stream */
  actions: SideActions;
};

const CHILD_STATE = {
  running: "sidebar.child.running",
  queued: "sidebar.child.queued",
  waiting: "sidebar.child.waiting",
  review: "sidebar.child.review",
  done: "sidebar.child.done",
} as const;
const CHILD_SIGNAL: Partial<Record<DelegatedState, RailSignal>> = { running: "run", waiting: "wait", review: "unread" };

/** Un panneau à la fois : menu d'une rangée, apparence d'un projet, reprise. */
type Panel =
  /** `row` : un même chat peut paraître deux fois, épinglé et sous son parent */
  | { kind: "thread"; id: string; row: string; moving: boolean }
  | { kind: "project"; key: string }
  | { kind: "add" }
  | { kind: "void"; x: number; y: number }
  | { kind: "style"; root: string; anchor: HTMLElement }
  | { kind: "resume"; root: string; provider: ResumeProvider; anchor: HTMLElement | null };

function reveal(root: string) {
  revealItemInDir(root).catch(() => openUrl(`file://${root}`).catch(() => {}));
}

function ViewPane({ view }: { view: SideView }) {
  const [query, setQuery] = useState("");
  return (
    <>
      <SearchField
        className="side-search"
        aria-label={view.searchLabel}
        placeholder={t("action.search")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !query) return;
          event.stopPropagation();
          setQuery("");
        }}
      />
      <div className="side-view">{view.render(query)}</div>
    </>
  );
}

export default memo(function Sidebar(p: SidebarProps) {
  const { projects, projMeta, threads, unread, signals, activeId, activeProject, actions } = p;
  const listRef = useRef<HTMLDivElement>(null);
  const byId = useMemo(() => new Map(threads.map((thread) => [thread.id, thread])), [threads]);
  const activeThread = activeId ? byId.get(activeId) : undefined;

  // -- groupes ----------------------------------------------------------------
  const working = activeThread ? groupKeyOf(threadRoot(activeThread))
    : activeProject || activeId ? groupKeyOf(activeProject) : null;
  const groups = useSideGroups(working, activeId);
  const current = working ?? DISCUSSIONS;
  const model = useMemo(() => deriveSideColumn({
    projects, activeProject, activeId, threads, favorites: p.favorites, threadOrder: p.threadOrder,
    open: groups.open, more: groups.more,
  }), [projects, activeProject, activeId, threads, p.favorites, p.threadOrder, groups.open, groups.more]);
  const symbols = useMemo(
    () => projectSymbols(model.groups.flatMap((group) => (group.kind === "project" ? [group.key] : [])), projMeta),
    [model.groups, projMeta],
  );
  const pinnedIds = useMemo(() => model.pinned.map((thread) => thread.id), [model.pinned]);
  const holdsActive = (id: string) => id === activeId || !!model.childrenByParent.get(id)?.some((child) => child.id === activeId);
  const activeShown = model.visibleThreadIds.some(holdsActive);
  const nameOf = (key: string) => (key === DISCUSSIONS ? t("discussions.title") : projectName(key, projMeta[key]));

  // Chats continués avec un autre agent. Ceux qu'un chat a lancés sont rangés
  // sous lui : ils ne comptent pas ici.
  const families = useMemo(() => {
    const nested = new Set([...model.childrenByParent.values()].flat().map((thread) => thread.id));
    return conversationFamilies(threads.filter((thread) => !nested.has(thread.id)));
  }, [threads, model.childrenByParent]);
  const [relatedId, setRelatedId] = useState<string | null>(null);
  const onFamilyPreview = useCallback((id: string, shown: boolean) => {
    setRelatedId((now) => (shown ? id : now === id ? null : now));
  }, []);
  /** chats dont on a plié ou déplié les fils à la main */
  const [childToggles, setChildToggles] = useState<Record<string, boolean>>({});

  // -- signaux ----------------------------------------------------------------
  const signalOf = (thread: Thread): RailSignal | null => {
    if (signals) return signals.threads[thread.id] ?? null;
    if (thread.status === "running") return "run";
    return unread.has(thread.id) && thread.id !== activeId ? "unread" : null;
  };
  const stateOf = (child: Thread) => delegatedState(child, false, unread.has(child.id));
  const signalOfAll = (list: readonly Thread[]) => strongest(list.map(signalOf));

  // -- panneaux, renommage, sélection -------------------------------------------
  const [panel, setPanel] = useState<Panel | null>(null);
  const closePanel = () => setPanel(null);
  // Un menu se referme APRÈS avoir lancé son action : il ne doit pas emporter
  // le panneau que cette action vient d'ouvrir.
  const closeMenu = (kind: Panel["kind"]) => setPanel((now) => (now?.kind === kind ? null : now));
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  // Échap retire le champ, et le champ retiré perd le focus : sans ce repère,
  // l'abandon validerait quand même.
  const editingId = useRef<string | null>(null);
  const editRef = useCallback((input: HTMLInputElement | null) => { input?.focus(); }, []);
  const edit = (id: string, text: string) => { editingId.current = id; setEditing({ id, text }); };
  const endEdit = (id: string, text: string | null, save: (id: string, text: string) => void) => {
    if (editingId.current !== id) return;
    editingId.current = null;
    setEditing(null);
    if (text !== null) save(id, text);
  };
  const context = `${activeProject}|${p.view?.id}`;
  // Une vue qui prend la place de la liste emporte ce qui y était ouvert.
  const [viewShown, setViewShown] = useState(p.view?.id);
  if (viewShown !== p.view?.id) {
    setViewShown(p.view?.id);
    setPanel(null);
    setEditing(null);
  }
  const selection = useThreadSelection({ visibleIds: model.visibleThreadIds, context, onDelete: actions.deleteThread });

  // Le chat ouvert depuis la palette, une notification ou un onglet se voit
  // dans la liste, sans la faire défiler plus que nécessaire.
  useEffect(() => {
    if (activeId) listRef.current?.querySelector("[data-active]")?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  // La palette et l'accueil ouvrent la reprise sans passer par la colonne.
  useEffect(() => {
    const onOpenResume = (event: Event) => setPanel({
      kind: "resume",
      root: isDiscussionContext(activeProject) ? "" : activeProject!,
      provider: (event as CustomEvent).detail?.provider === "codex" ? "codex" : "claude",
      anchor: listRef.current?.querySelector<HTMLElement>("[data-current] > .side-row") ?? null,
    });
    window.addEventListener("atelier-open-resume", onOpenResume);
    return () => window.removeEventListener("atelier-open-resume", onOpenResume);
  }, [activeProject]);

  const dragPinned = useRowDrag(actions.reorderFavorites);
  const dragProject = useRowDrag(actions.reorderProjects);

  // -- rangées ------------------------------------------------------------------
  function threadRow(thread: Thread, kind: "pinned" | "chat" | "child", parent?: Thread) {
    const row = parent ? `${parent.id}/${thread.id}` : `${kind}/${thread.id}`;
    const open = panel?.kind === "thread" && panel.row === row;
    const children = kind === "child" ? [] : model.childrenByParent.get(thread.id) ?? [];
    // Dépliés d'office quand le chat ou l'un de ses fils est ouvert (sinon le
    // fil actif serait introuvable), puis selon le choix de la personne, puis
    // tant qu'un fil travaille ou attend quelque chose d'elle.
    const childrenOpen = children.some((child) => child.id === activeId)
      || (childToggles[thread.id] ?? (thread.id === activeId || children.some((child) => stateOf(child) !== "done")));
    const own = signalOf(thread);
    const state = kind === "child" ? stateOf(thread) : null;
    const signal = state ? own ?? CHILD_SIGNAL[state] ?? null
      : children.length && !childrenOpen ? strongest([own, signalOfAll(children)]) : own;
    const family = kind === "child" ? undefined : families.get(thread.id);
    const origin = thread.fork && byId.get(thread.fork.parentThreadId);
    const editable = editing?.id === thread.id && kind !== "child";
    const rename = () => edit(thread.id, rawThreadTitle(thread));
    return (
      <Fragment key={thread.id}>
        <ThreadRow
          thread={thread}
          kind={kind}
          active={thread.id === activeId}
          signal={signal}
          note={signals?.notes[thread.id]}
          selected={selection.ids.has(thread.id) && kind !== "child"}
          seal={kind === "pinned" ? chatSealFor(thread.id, p.chatSeals) : undefined}
          project={kind === "pinned" ? nameOf(groupKeyOf(threadRoot(thread))) : undefined}
          state={state ? t(CHILD_STATE[state]) : undefined}
          heartbeat={p.heartbeatThreadIds?.has(thread.id)}
          linkedCount={family && linkedConversations(threads, thread.id).length}
          fork={thread.fork ? { depth: thread.fork.depth, parentTitle: origin ? threadTitle(origin) : t("tabs.untitled") } : undefined}
          family={family}
          familyPreviewed={!!family && family.id === relatedId}
          onOpenFamilyThread={(other) => actions.openThread(other.id, threadRoot(other))}
          onUnlinkFamilyThread={actions.unlink}
          onFamilyPreviewChange={onFamilyPreview}
          nested={children.length ? {
            count: children.length,
            open: childrenOpen,
            onToggle: () => setChildToggles((all) => ({ ...all, [thread.id]: !childrenOpen })),
          } : undefined}
          favorite={p.favorites.includes(thread.id)}
          onToggleFavorite={kind === "child" ? undefined : () => actions.toggleFavorite(thread.id)}
          editing={editable ? {
            text: editing.text,
            ref: editRef,
            onChange: (text) => setEditing({ id: thread.id, text }),
            onCommit: () => endEdit(thread.id, editing.text.trim() || null, actions.renameThread),
            onCancel: () => endEdit(thread.id, null, actions.renameThread),
          } : undefined}
          drag={kind === "pinned" ? dragPinned(thread.id) : undefined}
          onClick={(event) => {
            if (kind === "child" || !selection.select(event, thread.id)) actions.openThread(thread.id, threadRoot(thread));
          }}
          onRename={kind === "child" ? undefined : rename}
          menuOpen={open}
          onMenuOpenChange={(next) => (next ? setPanel({ kind: "thread", id: thread.id, row, moving: false }) : closeMenu("thread"))}
          menuItems={threadMenuItems(thread, kind === "pinned", {
            threads, projects, projMeta, favorites: pinnedIds, chatSeals: p.chatSeals, linkProviders: p.linkProviders,
            selectedCount: selection.ids.has(thread.id) ? selection.ids.size : 1,
            moving: open && panel.moving,
            onMoving: (moving) => setPanel({ kind: "thread", id: thread.id, row, moving }),
            onRename: rename,
            onToggleFavorite: actions.toggleFavorite,
            onReorderFavorite: actions.reorderFavorites,
            onSetSeal: actions.setSeal,
            onContinueWith: actions.continueWith,
            onUnlink: actions.unlink,
            onDelete: () => { void selection.remove(thread.id); },
          })}
        />
        {childrenOpen && children.map((child) => threadRow(child, "child", thread))}
      </Fragment>
    );
  }

  const resumeItem = (root: string, anchor: () => HTMLElement | null): LazyDropdownMenuItem => ({
    key: "resume",
    label: `${t("sidebar.resume-title")}…`,
    onSelect: () => setPanel({ kind: "resume", root, provider: "claude", anchor: anchor() }),
  });

  function projectMenu(root: string, anchor: () => HTMLElement | null): LazyDropdownMenuItem[] {
    return [
      { key: "new", label: t("action.new-chat"), onSelect: () => actions.newChatIn(root) },
      { key: "home", label: t("project.home"), onSelect: () => actions.projectHome(root) },
      resumeItem(root, anchor),
      { key: "rename", label: t("action.rename"), separatorBefore: true, onSelect: () => edit(root, nameOf(root)) },
      { key: "style", label: t("project.customize"), onSelect: () => { const at = anchor(); if (at) setPanel({ kind: "style", root, anchor: at }); } },
      { key: "settings", label: t("project.settings"), onSelect: () => actions.projectSettings(root) },
      { key: "reveal", label: t("project.reveal-finder"), onSelect: () => reveal(root) },
      { key: "remove", label: t("project.remove"), destructive: true, separatorBefore: true, onSelect: () => actions.removeProject(root) },
    ];
  }

  function groupRow(group: SideGroup) {
    const { key } = group;
    const root = group.kind === "project" ? key : null;
    const isCurrent = key === current;
    const toggle = () => groups.setGroup(key, !group.open);
    const hidden = group.hidden;
    const hiddenSignal = signalOfAll(hidden);
    return (
      <ProjectRow
        key={key}
        name={nameOf(key)}
        root={root}
        meta={root ? projMeta[root] : undefined}
        symbol={symbols[key]}
        current={isCurrent}
        page={isCurrent && !activeShown}
        open={group.open}
        signal={signalOfAll(group.members)}
        notes={group.members.flatMap((thread) => {
          const note = signals?.notes[thread.id];
          return note ? [t("signal.note", { title: threadTitle(thread), what: note })] : [];
        })}
        editing={root && editing?.id === root ? {
          ref: editRef,
          onCommit: (name) => endEdit(root, name, actions.renameProject),
          onCancel: () => endEdit(root, null, actions.renameProject),
        } : undefined}
        drag={root ? dragProject(root) : undefined}
        onClick={() => {
          if (isCurrent) { toggle(); return; }
          groups.setGroup(key, true);
          if (root) actions.openProject(root);
          else actions.openDiscussions();
        }}
        onToggle={toggle}
        menuOpen={panel?.kind === "project" && panel.key === key}
        onMenuOpenChange={(open) => (open ? setPanel({ kind: "project", key }) : closeMenu("project"))}
        menuItems={(anchor) => (root ? projectMenu(root, anchor) : [
          { key: "new", label: t("action.new-chat"), onSelect: () => actions.newChatIn("") },
          resumeItem("", anchor),
        ])}
        action={root && isCurrent && (
          <LazyBoundary fallback={null}><GitHubSync key={root} root={root} /></LazyBoundary>
        )}
      >
        <ul className="side-chats" aria-label={nameOf(key)}>
          {group.threads.map((thread) => threadRow(thread, "chat"))}
          {group.threads.length === 0 && (
            <li className="side-note">
              {t(group.allPinned ? "sidebar.all-pinned" : root ? "sidebar.empty-project" : "sidebar.empty-unscoped")}
            </li>
          )}
          {group.long && (
            <li className="side-item">
              <RowButton className="side-row side-more" onClick={() => groups.toggleMore(key)}>
                <span className="side-label">
                  {hidden.length ? t("sidebar.show-more", { count: hidden.length }) : t("sidebar.show-less")}
                </span>
                {hiddenSignal && <span className="side-end"><RailSignalMark signal={hiddenSignal} /></span>}
              </RowButton>
            </li>
          )}
        </ul>
      </ProjectRow>
    );
  }

  const addItems: LazyDropdownMenuItem[] = [
    { key: "folder", label: t("projects.open-folder-menu"), onSelect: actions.openFolder },
    { key: "new", label: t("projects.new-menu"), onSelect: actions.newProject },
  ];
  /** clic droit ou double-clic à côté des rangées */
  const inVoid = (event: MouseEvent<HTMLElement>) => event.target === event.currentTarget;

  return (
    <nav className="side-col" data-view={p.view ? "" : undefined} aria-label={t("rail.nav")}>
      <SideNav view={p.activeView} inbox={p.inbox} onNewChat={actions.newChat} onSelectView={actions.selectView} />
      {p.view && <ViewPane key={p.view.id} view={p.view} />}
      {/* Une vue cache la liste sans la démonter : repliée, la colonne montre
          encore les projets, et la liste revient là où on l'a laissée. */}
      <div
        ref={listRef}
        className="side-list"
        data-side-list=""
        data-pinned-open={pinnedIds.some(holdsActive) || undefined}
        onKeyDown={selection.onKeyDown}
        onDoubleClick={(event) => { if (inVoid(event)) actions.newChat(); }}
        onContextMenu={(event) => {
          if (!inVoid(event)) return;
          event.preventDefault();
          setPanel({ kind: "void", x: event.clientX, y: event.clientY });
        }}
      >
        {model.pinned.length > 0 && (
          <>
            <h3 className="side-sec"><span className="side-label">{t("sidebar.pinned")}</span></h3>
            <ul className="side-pinned" aria-label={t("rail.pinned")}>
              {model.pinned.map((thread) => threadRow(thread, "pinned"))}
            </ul>
          </>
        )}
        <h3 className="side-sec">
          <RowButton className="side-label" data-tour="projects"
            title={`${t("projects.all")} (${shortcutLabel("mod+shift+P")})`} onClick={actions.allProjects}>
            {t("sidebar.projects")}
          </RowButton>
          <LazyDropdownMenu
            open={panel?.kind === "add"}
            onOpenChange={(open) => (open ? setPanel({ kind: "add" }) : closeMenu("add"))}
            label={t("action.add-project")}
            align="start"
            className="side-menu"
            trigger={
              <IconButton size="s" className="side-act side-add" label={t("action.add-project")} title={t("action.add-project")} aria-haspopup="menu">
                <PlusIcon size={14} />
              </IconButton>
            }
            items={addItems}
          />
        </h3>
        <ul className="side-projects">{model.groups.map(groupRow)}</ul>
      </div>
      <SideFoot onSettings={actions.settings} />

      {panel?.kind === "void" && (
        <LazyDropdownMenu
          open
          onOpenChange={(open) => { if (!open) closeMenu("void"); }}
          align="start"
          sideOffset={0}
          label={t("rail.bar-actions")}
          className="side-menu"
          trigger={<RowButton className="side-point" style={{ left: panel.x, top: panel.y }} tabIndex={-1} aria-label={t("rail.bar-actions")} />}
          items={[
            { key: "chat", label: <><SquarePenIcon size={14} />{t("action.new-chat")}</>, onSelect: actions.newChat },
            { key: "folder", label: <><FolderPlusIcon size={14} />{t("projects.open-folder-menu")}</>, onSelect: actions.openFolder },
            { key: "side", label: <><PanelLeftIcon size={14} />{t("sidebar.toggle")}</>, separatorBefore: true, onSelect: actions.toggleSide },
          ]}
        />
      )}
      {panel?.kind === "style" && (
        <ProjectStyleMenu
          key={panel.root}
          root={panel.root}
          meta={projMeta[panel.root]}
          onSetMeta={actions.setProjectMeta}
          onClose={closePanel}
          anchor={panel.anchor}
        />
      )}
      {panel?.kind === "resume" && (
        <Suspense fallback={null}>
          <ResumePopover
            key={`${panel.root}|${panel.provider}`}
            root={panel.root}
            provider={panel.provider}
            anchor={panel.anchor}
            onImport={actions.importSession}
            onClose={closePanel}
          />
        </Suspense>
      )}
    </nav>
  );
});

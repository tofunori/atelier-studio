import { isDiscussionContext, isDiscussionRoot } from "../lib/discussions";
// Panneau Projets = Research Navigator du projet actif (plan 024, option A
// approuvée). Le panneau ne répond qu'à une question : « dans ce projet, quel
// travail reprendre et quelles conversations ouvrir ? ». Le changement de
// projet reste GLOBAL (rail / top bar) — le nom local n'est pas un sélecteur.
// Sans projet actif, le même panneau devient « Chats sans projet ».
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { confirm as tauriConfirm, message as tauriMessage } from "@tauri-apps/plugin-dialog";
import { revealItemInDir, openUrl } from "@tauri-apps/plugin-opener";
import { Thread } from "../lib/ws";
import { showError } from "./ui/toast";
import { wsSend } from "../lib/wsBus";
import { clockText, dayText } from "../lib/dateText";
import { t } from "../lib/i18n";
import { providerName } from "../lib/providerName";
import { customProjectName } from "../lib/projectsHome";
const tr = t; // alias historique (t masqué par des variables locales dans les .map)
import { LazyDropdownMenuItem } from "./ui/LazyDropdownMenu";
import { Button, SearchField, SegmentedControl, copyText } from "./ui";
import {
  Sidebar as ShadcnSidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarProvider,
} from "./shadcn/sidebar";
import {
  CONVERSATIONS_VISIBLE,
  deriveProjectNavigatorModel,
  recencyBucketAt,
  type RecencyBucket,
} from "./sidebar/projectNavigatorModel";
import { ProjectHeader } from "./sidebar/ProjectHeader";
import { ThreadRow } from "./sidebar/ThreadRow";
import { PROJ_ICONS, ProjIcon } from "./sidebar/projectIcons";
import { ChevronIcon } from "./icons";
import { ProjectStyleMenu } from "./sidebar/ProjectStyleMenuLazy";
import type { ProjectStyleAnchor } from "./sidebar/ProjectStyleMenu";
import { Popover } from "./shadcn/popover";
import { MenuPanelContent, MenuPanelItem } from "./ui/MenuPanel";
import {
  conversationFamilies,
  delegatedChildrenByParent,
  delegatedState,
  linkedConversations,
} from "../lib/threadLinks";
import { ChildThreadRow } from "./sidebar/ChildThreadRow";

// ré-exports publics — Rail et TopBar importent depuis ./Sidebar
export { PROJ_ICONS, ProjIcon };

type ThreadMenu = {
  threadId: string;
  /** A thread can be rendered in both the continuity tree and chronology. */
  source: string;
  mode: "main" | "move";
};

/** Envoie moveThread si le chat n'est pas en cours (refus serveur sinon,
 *  mais mieux vaut éviter l'aller-retour) ; ferme le menu appelant. */
export function moveThreadTo(thread: Thread | undefined, projectRoot: string, close: () => void) {
  if (!thread) { close(); return; }
  if (thread.status === "running") {
    tauriMessage(t("thread.move-running"), { kind: "warning" }).catch(() => {});
    close();
    return;
  }
  wsSend({ type: "moveThread", threadId: thread.id, projectRoot });
  close();
}

export type RecencyRow =
  | { kind: "section"; bucket: RecencyBucket }
  | { kind: "thread"; thread: Thread };

// titre lisible : un titre qui est un chemin absolu devient "…/nom-de-fichier"
function niceTitle(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  const title = raw || t("tabs.untitled");
  const m = /^(\/[\w~. -]+(?:\/[\w~. -]+)+)([\s\S]*)$/.exec(title);
  if (!m) return title;
  const base = m[1].split("/").filter(Boolean).pop() ?? m[1];
  const rest = m[2].trim();
  return rest ? `${base} · ${rest.slice(0, 40)}` : base;
}

function threadRoot(th: Thread): string {
  return typeof (th as any).projectRoot === "string" ? (th as any).projectRoot : "";
}

// Migration douce : les fils forkés avant le marqueur de branche portent le
// préfixe « ⑂ » (parfois répété) dans leur titre. On le retire à l'affichage,
// la profondeur venant désormais de `thread.fork`. Rien n'est réécrit sur disque.
const FORK_TITLE_PREFIX = /^(?:\u2442\s*)+/;

export function rawThreadTitle(th: Thread): string {
  const raw = (th as any).title;
  const clean = typeof raw === "string" ? raw.replace(FORK_TITLE_PREFIX, "").trim() : "";
  return clean || "Sans titre";
}

export function threadTitle(th: Thread): string {
  return niceTitle(rawThreadTitle(th));
}

export function recencyLabelKey(bucket: RecencyBucket) {
  switch (bucket) {
    case "today": return "sidebar.recency.today";
    case "yesterday": return "sidebar.recency.yesterday";
    case "last7": return "sidebar.recency.last7";
    case "older": return "sidebar.recency.older";
  }
}

/** Rangées groupées par bucket de récence — consommé par le flyout du Rail. */
export function withRecencySections(threads: Thread[]): RecencyRow[] {
  const rows: RecencyRow[] = [];
  const now = Date.now();
  let current: RecencyBucket | null = null;
  for (const thread of threads) {
    const bucket = recencyBucketAt(thread, now);
    if (bucket !== current) {
      rows.push({ kind: "section", bucket });
      current = bucket;
    }
    rows.push({ kind: "thread", thread });
  }
  return rows;
}

/** Vue ouverte à la place des chats (Surlignés, Automatisations). La colonne
 *  garde son en-tête, ses rangées et sa recherche, qui filtre alors la vue. */
export type SideView = {
  id: string;
  /** nom du champ de recherche tant que la vue est ouverte */
  searchLabel: string;
  render: (query: string) => React.ReactNode;
};

export default function Sidebar(p: {
  projects: string[];
  threads: Thread[];
  unread: Set<string>;
  heartbeatThreadIds?: Set<string>;
  favorites: string[];
  chatSeals?: Record<string, string>;
  onToggleFavorite: (id: string) => void;
  threadOrder: "recent" | "manual";
  activeProject: string | null;
  activeId: string | null;
  onSelect: (threadId: string, projectRoot: string) => void;
  onNew: (projectRoot: string) => void;
  onNewChat: () => void;
  onImportSession: (provider: "claude" | "codex", sessionId: string, title: string, projectRoot?: string) => void;
  onDelete: (threadId: string) => void;
  onRemoveProject: (root: string) => void;
  onRename: (threadId: string, title: string) => void;
  projMeta: Record<string, { color?: string; label?: string; name?: string }>;
  onProjectSettings?: (root: string) => void;
  /** menu du nom du projet : projets récents, écran des projets, ouvrir, créer */
  projectMenu?: import("./sidebar/ProjectHeader").ProjectSwitchMenu;
  /** rangées nommées de la colonne unifiée (À traiter, Surlignés…), entre
   *  l'en-tête du projet et la liste — variante A du 2026-11-08 */
  nav?: React.ReactNode;
  view?: SideView;
  /** replie la colonne en rail d'icônes */
  onCollapse?: () => void;
  /** colonne unifiée : la tuile du projet ramène à son accueil */
  onHome?: () => void;
  onSetMeta: (root: string, meta: { color?: string; label?: string }) => void;
  linkProviders?: { id: string; label: string }[];
  onContinueWith?: (thread: Thread, provider: string) => void;
  onUnlinkConversation?: (childThreadId: string) => void;
}) {
  // -- état local ------------------------------------------------------------
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false); // « afficher plus », global
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const selAnchor = useRef<string | null>(null);
  const confirmingDelete = useRef<{ cancelled: boolean } | null>(null);
  // La boîte native peut répondre après un changement de contexte. Son
  // accord ne vaut que pour la sélection qui l'a ouverte.
  useLayoutEffect(() => () => {
    if (confirmingDelete.current) confirmingDelete.current.cancelled = true;
  }, [selected, p.activeProject, p.view?.id]);
  const [menu, setMenu] = useState<ThreadMenu | null>(null);
  const [projMenu, setProjMenu] = useState<{ root: string; anchor: ProjectStyleAnchor } | null>(null);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [resumeAnchor, setResumeAnchor] = useState<Element | null>(null);
  const resumeFallbackAnchor = useRef<HTMLDivElement>(null);
  const [resumeProv, setResumeProv] = useState<"claude" | "codex">("claude");
  const [sessions, setSessions] = useState<{ id: string; title: string; mtime: number; projectRoot?: string }[] | null>(null);
  const [resumeQuery, setResumeQuery] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [previewFamilyId, setPreviewFamilyId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const editRef = useRef<HTMLInputElement>(null);

  const chatQuery = p.view ? "" : query;
  const model = useMemo(
    () =>
      deriveProjectNavigatorModel({
        activeProject: p.activeProject,
        activeId: p.activeId,
        threads: p.threads,
        favorites: p.favorites,
        threadOrder: p.threadOrder,
        query: chatQuery,
        expanded,
      }),
    [p.activeProject, p.activeId, p.threads, p.favorites, p.threadOrder, chatQuery, expanded],
  );

  // Les fils délégués se rangent sous leur parent (règle 14 du modèle) : ils
  // ne comptent plus dans la « famille » ⊶, que gardent les conversations
  // continuées avec un autre agent.
  const familyByThread = useMemo(() => {
    const root = p.activeProject ?? "";
    const project = p.threads.filter((thread) => threadRoot(thread) === root);
    const nested = new Set([...delegatedChildrenByParent(project).values()].flat().map((thread) => thread.id));
    return conversationFamilies(project.filter((thread) => !nested.has(thread.id)));
  }, [p.activeProject, p.threads]);
  // bascule afficher/masquer les fils, choisie à la main pour un parent
  const [childToggles, setChildToggles] = useState<Record<string, boolean>>({});

  const handleFamilyPreviewChange = useCallback((familyId: string, previewed: boolean) => {
    setPreviewFamilyId((current) => previewed ? familyId : current === familyId ? null : current);
  }, []);

  // changement de contexte (projet ou vue) : reset recherche + multi-sélection,
  // menus fermés ; « expanded » reste global (décision plan 024, étape 7). Une
  // sélection gardée sous une vue serait supprimée par Suppr sans être visible.
  useEffect(() => {
    setQuery("");
    setSelected(new Set());
    selAnchor.current = null;
    setMenu(null);
    setProjMenu(null);
    setEditingId(null);
    setPreviewFamilyId(null);
    setChildToggles({});
  }, [p.activeProject, p.view?.id]);

  // Un filtre, un repli ou la disparition d'un fil ne doivent jamais laisser
  // une sélection destructible sous une liste qui ne la montre plus.
  useEffect(() => {
    if (!selected.size) return;
    const visible = new Set(model.visibleThreadIds);
    if ([...selected].some((id) => !visible.has(id))) {
      setSelected(new Set([...selected].filter((id) => visible.has(id))));
      selAnchor.current = null;
    }
  }, [model.visibleThreadIds, selected]);

  // -- reprise de session (contrat conservé : événements globaux) ------------
  useEffect(() => {
    const onSessions = (e: Event) => setSessions((e as CustomEvent).detail);
    window.addEventListener("sessions-list", onSessions);
    return () => window.removeEventListener("sessions-list", onSessions);
  }, []);

  useEffect(() => {
    const onOpenResume = (e: Event) => {
      const provider = (e as CustomEvent).detail?.provider === "codex" ? "codex" : "claude";
      openResume(provider);
    };
    window.addEventListener("atelier-open-resume", onOpenResume);
    return () => window.removeEventListener("atelier-open-resume", onOpenResume);
  }, [p.activeProject]);

  function openResume(prov: "claude" | "codex", anchor?: Element | null) {
    setResumeProv(prov);
    setResumeAnchor(anchor ?? null);
    setSessions(null);
    setResumeQuery("");
    setResumeOpen(true);
    wsSend({ type: "listSessions", provider: prov, projectRoot: p.activeProject ?? "" });
  }

  // plus aucun overlay géré à la main ici : ProjectStyleMenu et resume-pop
  // sont des Popover Base UI (dismiss, Escape et retour focus inclus)

  useEffect(() => {
    if (editingId) editRef.current?.focus();
  }, [editingId]);

  // -- renommage ---------------------------------------------------------------
  function commitRename() {
    if (editingId && editText.trim()) p.onRename(editingId, editText.trim());
    setEditingId(null);
  }

  function startRename(th: Thread) {
    setEditText(rawThreadTitle(th));
    setEditingId(th.id);
  }

  // -- sélection multiple (Shift/Cmd, Échap, Suppr) — ordre du modèle ----------
  function handleThreadClick(e: React.MouseEvent, th: Thread) {
    if (e.shiftKey) {
      e.preventDefault();
      const ids = model.visibleThreadIds;
      const anchor = selAnchor.current && ids.includes(selAnchor.current) ? selAnchor.current : th.id;
      const a = ids.indexOf(anchor);
      const b = ids.indexOf(th.id);
      const range = ids.slice(Math.min(a, b), Math.max(a, b) + 1);
      setSelected((prev) => new Set([...prev, ...range]));
      return;
    }
    if (e.metaKey || e.ctrlKey) {
      e.preventDefault();
      selAnchor.current = th.id;
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(th.id)) next.delete(th.id);
        else next.add(th.id);
        return next;
      });
      return;
    }
    selAnchor.current = th.id;
    if (selected.size) setSelected(new Set());
    p.onSelect(th.id, threadRoot(th));
  }

  async function deleteSelected(fallbackId: string) {
    // La sélection multiple ne s'applique que si le fil visé en fait partie :
    // un clic droit (ou ⋯) sur un autre fil ne vide pas la sélection, et sans
    // cette garde la suppression frappait les fils sélectionnés — déjà
    // supprimés ou pas — et jamais celui qu'on venait de viser.
    if (confirmingDelete.current) return;
    const group = selected.has(fallbackId);
    const ids = group ? [...selected] : [fallbackId];
    if (group && ids.some((id) => !model.visibleThreadIds.includes(id))) return;
    if (ids.length > 1) {
      const request = { cancelled: false };
      confirmingDelete.current = request;
      try {
        const accepted = await tauriConfirm(tr("sidebar.delete-many-confirm", { count: ids.length }), { kind: "warning" });
        if (accepted !== true || request.cancelled) return;
      } catch {
        void showError(t("sidebar.delete-confirm-failed"));
        return;
      } finally {
        confirmingDelete.current = null;
      }
    }
    for (const id of ids) p.onDelete(id);
    setSelected(new Set());
    selAnchor.current = null;
  }

  // La suppression appartient à une ligne sélectionnée, jamais à la fenêtre
  // entière (champ de recherche, nouveau chat, menu, autre panneau…).
  function onListKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!selected.size || e.defaultPrevented || e.nativeEvent.isComposing || menu || projMenu || resumeOpen || editingId) return;
    if (e.key === "Escape") { setSelected(new Set()); return; }
    if (e.key !== "Delete" && e.key !== "Backspace") return;
    const target = e.target;
    if (!(target instanceof HTMLElement) || !target.matches(".pnav-row.multi-sel .pnav-row-main")
      || !e.currentTarget.contains(target) || target !== document.activeElement) return;
    e.preventDefault();
    if (!e.repeat) void deleteSelected([...selected][0]);
  }

  // -- menu de conversation (bouton ⋯, clic droit) -----------------------------
  function openThreadMenu(threadId: string, source: string) {
    setMenu({ threadId, source, mode: "main" });
  }

  function threadMenuItems(thread: Thread, source: string): LazyDropdownMenuItem[] {
    const isOpen = menu?.threadId === thread.id && menu.source === source;
    if (isOpen && menu?.mode === "move") {
      return [
        {
          key: "back",
          label: <><span className="ui-chevron-back"><ChevronIcon size={12} /></span><span>{t("thread.move")}</span></>,
          keepOpen: true,
          onSelect: () => setMenu({ threadId: thread.id, source, mode: "main" }),
        },
        ...p.projects
          .filter((root) => root !== threadRoot(thread))
          .map((root) => ({
            key: `move-${root}`,
            label: root.split("/").pop() ?? root,
            onSelect: () => moveThreadTo(thread, root, () => setMenu(null)),
          })),
      ];
    }
    const related = linkedConversations(p.threads, thread.id);
    const continueProviders = (p.linkProviders ?? []).filter(
      (provider) => provider.id !== thread.provider,
    );
    const unlinkItems: LazyDropdownMenuItem[] = related.map((relation) => ({
      key: `linked-unlink-${relation.childThreadId}`,
      label: related.length === 1
        ? t("linkedConversation.unlinkFrom", { title: threadTitle(relation.thread) })
        : `${providerName(relation.thread.provider)} · ${threadTitle(relation.thread)}`,
      onSelect: () => {
        p.onUnlinkConversation?.(relation.childThreadId);
        setMenu(null);
      },
    }));

    return [
      {
        key: "rename",
        label: t("action.rename"),
        onSelect: () => {
          startRename(thread);
          setMenu(null);
        },
      },
      {
        key: "favorite",
        label: p.favorites.includes(thread.id)
          ? t("action.remove-favorite")
          : t("action.add-favorite"),
        onSelect: () => {
          p.onToggleFavorite(thread.id);
          setMenu(null);
        },
      },
      {
        key: "copy-resume",
        label: t("action.copy-resume"),
        onSelect: () => {
          copyResumeCommand(thread);
          setMenu(null);
        },
      },
      ...(p.onContinueWith && continueProviders.length
        ? [{
            key: "linked-continue",
            label: t("linkedConversation.continueWith"),
            disabled: thread.status === "running" || !thread.projectRoot,
            children: continueProviders.map((provider) => ({
              key: `linked-continue-${provider.id}`,
              label: provider.label,
              onSelect: () => {
                p.onContinueWith?.(thread, provider.id);
                setMenu(null);
              },
            })),
          }]
        : []),
      ...(p.onUnlinkConversation && unlinkItems.length === 1
        ? unlinkItems
        : p.onUnlinkConversation && unlinkItems.length > 1
          ? [{
              key: "linked-unlink",
              label: t("linkedConversation.unlinkFromMany"),
              children: unlinkItems,
            }]
          : []),
      ...(!isDiscussionRoot(thread.projectRoot) && p.projects.some((root) => root !== threadRoot(thread))
        ? [{
            key: "move",
            label: t("thread.move"),
            keepOpen: true,
            onSelect: () => setMenu({ threadId: thread.id, source, mode: "move" }),
          }]
        : []),
      {
        key: "delete",
        label: selected.size > 1 && selected.has(thread.id)
          ? tr("sidebar.delete-many", { count: selected.size })
          : t("action.delete"),
        destructive: true,
        separatorBefore: true,
        onSelect: () => {
          void deleteSelected(thread.id);
          setMenu(null);
        },
      },
    ];
  }

  function copyResumeCommand(th: Thread | undefined) {
    if (!th?.sessionId) return;
    const cmd =
      th.provider === "codex"
        ? `codex resume ${th.sessionId}`
        : `cd ${JSON.stringify(th.projectRoot || "~")} && claude --resume ${th.sessionId}`;
    void copyText(cmd);
  }

  // -- rendu d'une ligne --------------------------------------------------------
  function renderRow(
    th: Thread,
    kind: "pinned" | "conversation",
  ) {
    const relatedCount = linkedConversations(p.threads, th.id).length;
    const fork = th.fork
      ? {
          depth: th.fork.depth,
          parentTitle: (() => {
            const parent = p.threads.find((other) => other.id === th.fork?.parentThreadId);
            return parent ? threadTitle(parent) : "Sans titre";
          })(),
        }
      : undefined;
    const rowSource = `${kind}:${th.id}`;
    const family = familyByThread.get(th.id);
    const children = model.childrenByParent.get(th.id) ?? [];
    const states = children.map((child) => delegatedState(child, false, p.unread.has(child.id)));
    // Ouverts d'office quand le parent ou un fil est ouvert (sinon le fil
    // actif serait introuvable), puis selon le choix de l'utilisateur, puis
    // tant qu'un fil travaille ou attend quelque chose de lui.
    const childOpen = children.some((child) => child.id === p.activeId)
      || (childToggles[th.id] ?? (th.id === p.activeId || states.some((state) => state !== "done")));
    const row = (
      <ThreadRow
        key={th.id}
        thread={th}
        kind={kind}
        title={threadTitle(th)}
        rawTitle={rawThreadTitle(th)}
        active={th.id === p.activeId}
        selected={selected.has(th.id)}
        unread={p.unread.has(th.id)}
        heartbeat={p.heartbeatThreadIds?.has(th.id) ?? false}
        linkedConversationCount={relatedCount}
        fork={fork}
        family={family}
        familyPreviewed={family?.id === previewFamilyId}
        onOpenFamilyThread={(thread) => p.onSelect(thread.id, threadRoot(thread))}
        onUnlinkFamilyThread={p.onUnlinkConversation}
        onFamilyPreviewChange={handleFamilyPreviewChange}
        favorite={p.favorites.includes(th.id)}
        chatSeals={p.chatSeals}
        editing={editingId === th.id}
        editText={editText}
        editRef={editRef}
        onEditChange={setEditText}
        onEditCommit={commitRename}
        onEditCancel={() => setEditingId(null)}
        onRowClick={(e) => handleThreadClick(e, th)}
        onRowDoubleClick={() => startRename(th)}
        onRowContextMenu={(e) => {
          e.preventDefault();
          openThreadMenu(th.id, rowSource);
        }}
        onToggleFavorite={() => p.onToggleFavorite(th.id)}
        onOpenMenu={() => openThreadMenu(th.id, rowSource)}
        menuOpen={menu?.threadId === th.id && menu.source === rowSource}
        onMenuOpenChange={(open) => {
          if (open) openThreadMenu(th.id, rowSource);
          else setMenu(null);
        }}
        menuItems={threadMenuItems(th, rowSource)}
        nestedThreads={children.length ? {
          count: children.length,
          open: childOpen,
          onToggle: () => setChildToggles((current) => ({ ...current, [th.id]: !childOpen })),
        } : undefined}
      />
    );
    if (!children.length || !childOpen) return row;
    return (
      <Fragment key={th.id}>
        {row}
        {children.map((child, index) => {
          const childSource = `${kind}:${th.id}:${child.id}`;
          return (
            <ChildThreadRow
              key={child.id}
              thread={child}
              title={threadTitle(child)}
              state={states[index]}
              active={child.id === p.activeId}
              unread={p.unread.has(child.id)}
              onOpen={() => p.onSelect(child.id, threadRoot(child))}
              onContextMenu={(e) => {
                e.preventDefault();
                openThreadMenu(child.id, childSource);
              }}
              menuOpen={menu?.threadId === child.id && menu.source === childSource}
              onMenuOpenChange={(open) => {
                if (open) openThreadMenu(child.id, childSource);
                else setMenu(null);
              }}
              menuItems={threadMenuItems(child, childSource)}
            />
          );
        })}
      </Fragment>
    );
  }

  const meta = p.activeProject ? p.projMeta[p.activeProject] : undefined;
  const headerName =
    model.mode === "unscoped"
      ? t("sidebar.no-project-title")
      : customProjectName(meta) ?? model.identity?.name ?? "";

  const contextEmpty =
    !model.searching &&
    model.pinnedThreads.length === 0 &&
    model.conversationSections.length === 0;

  const shownConversations = model.conversationSections.reduce((n, s) => n + s.threads.length, 0);
  const resultsEmpty = model.searching && shownConversations === 0;

  return (
    <SidebarProvider className="tw:w-full tw:min-h-0">
      <ShadcnSidebar collapsible="none" className="sidebar pnav">
        <SidebarHeader ref={resumeFallbackAnchor} tabIndex={-1} className="tw:gap-0 tw:p-0">
          <ProjectHeader
            mode={model.mode}
            name={headerName}
            root={model.identity?.root ?? null}
            meta={meta}
            query={query}
            onQueryChange={setQuery}
            searchLabel={p.view?.searchLabel}
            onNew={() => (model.mode === "project" ? p.onNew(p.activeProject!) : p.onNewChat())}
            onOpenResume={openResume}
            onRevealFinder={() => {
              const root = p.activeProject;
              if (root) revealItemInDir(root).catch(() => openUrl("file://" + root).catch(() => {}));
            }}
            onProjectSettings={() => { if (p.activeProject) p.onProjectSettings?.(p.activeProject); }}
            onCustomize={(anchor) => {
              if (p.activeProject) setProjMenu({ root: p.activeProject, anchor });
            }}
            onRemoveProject={() => {
              if (p.activeProject) p.onRemoveProject(p.activeProject);
            }}
            switchMenu={p.projectMenu}
            onCollapse={p.onCollapse}
            onHome={p.onHome}
          />
        </SidebarHeader>
        {p.nav}

        <SidebarContent className="tw:min-h-0 tw:overflow-hidden tw:p-0">
          {p.view ? (
            <div className="side-view pnav-scroll" key={p.view.id}>{p.view.render(query)}</div>
          ) : (
          // key = contexte : remount + fondu 140 ms au changement de projet
          <div className="side-scroll pnav-scroll" onKeyDown={onListKeyDown} key={isDiscussionContext(p.activeProject) ? "@sans-projet" : p.activeProject!}>
        {contextEmpty && (
          <p className="pnav-empty">
            {t(model.mode === "project" ? "sidebar.empty-project" : "sidebar.empty-unscoped")}
          </p>
        )}

            {model.pinnedThreads.length > 0 && (
              <SidebarGroup className="pnav-group tw:p-0">
                <SidebarGroupLabel as="h3" className="pnav-sec tw:h-auto tw:rounded-none tw:p-0">
                  {t("sidebar.pinned")}
                </SidebarGroupLabel>
                <SidebarGroupContent className="tw:p-0">
                  <SidebarMenu className="pnav-list tw:p-0">
                    {model.pinnedThreads.map((th) => renderRow(th, "pinned"))}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            )}

            {(model.conversationSections.length > 0 || model.searching) && !resultsEmpty && (
              <SidebarGroup className="pnav-group tw:p-0">
                {/* Rubriques à un seul niveau : quand la liste porte ses
                    libellés de récence (Aujourd'hui, Hier…), le titre
                    « Conversations » ne reste que pour les lecteurs d'écran. */}
                <SidebarGroupLabel
                  as="h3"
                  className={
                    "pnav-sec tw:h-auto tw:rounded-none tw:p-0"
                    + (!model.searching && model.conversationSections[0]?.bucket ? " tw:sr-only" : "")
                  }
                >
                  {t(model.searching ? "sidebar.results" : "sidebar.conversations")}
                </SidebarGroupLabel>
                <SidebarGroupContent className="tw:p-0">
                  <SidebarMenu className="pnav-list tw:p-0">
                    {model.conversationSections.map((sec) => (
                      <Fragment key={sec.key}>
                        {sec.bucket && (
                          <li className="thread-recency-label" role="presentation">
                            {tr(recencyLabelKey(sec.bucket))}
                          </li>
                        )}
                        {sec.threads.map((th) => renderRow(th, "conversation"))}
                      </Fragment>
                    ))}
                  </SidebarMenu>
                  {model.hiddenCount > 0 && (
                    <Button variant="ghost" className="pnav-more" onClick={() => setExpanded(true)}>
                      {t("sidebar.older-count", { count: model.hiddenCount })}
                    </Button>
                  )}
                  {expanded && !model.searching && shownConversations > CONVERSATIONS_VISIBLE && (
                    <Button variant="ghost" className="pnav-more" onClick={() => setExpanded(false)}>
                      {t("sidebar.show-less")}
                    </Button>
                  )}
                </SidebarGroupContent>
              </SidebarGroup>
            )}

            {resultsEmpty && <p className="pnav-empty">{t("sidebar.no-results", { q: query })}</p>}
          </div>
          )}
        </SidebarContent>

        <Popover open={resumeOpen} onOpenChange={(next) => { if (!next) setResumeOpen(false); }}>
          <MenuPanelContent
            className="resume-pop"
            anchor={resumeAnchor ?? resumeFallbackAnchor}
            finalFocus={() => (
              typeof HTMLElement !== "undefined" && resumeAnchor instanceof HTMLElement
                ? resumeAnchor
                : resumeFallbackAnchor.current
            )}
            side="right"
            align="start"
            sideOffset={0}
          >
            <div className="resume-pop-title">{t("sidebar.resume-title")}</div>
            <SegmentedControl
              label={t("sidebar.resume-title")}
              value={resumeProv}
              onChange={(pv) => openResume(pv as "claude" | "codex", resumeAnchor)}
              options={[{ value: "claude", label: "Claude" }, { value: "codex", label: "Codex" }]}
            />
            <SearchField
              className="resume-search"
              value={resumeQuery}
              onChange={(event) => setResumeQuery(event.target.value)}
              placeholder={t("action.search")}
              aria-label={t("action.search")}
            />
            <div className="resume-list">
              {sessions === null && (
                <div className="resume-skeletons" role="status" aria-label={t("sidebar.loading")}>
                  {[0, 1, 2].map((i) => <span key={i} className="resume-skeleton" />)}
                </div>
              )}
              {sessions?.length === 0 && <div className="resume-empty">{t("sidebar.no-session")}</div>}
              {sessions?.filter((s) => {
                const needle = resumeQuery.trim().toLocaleLowerCase();
                return !needle || `${s.title} ${s.projectRoot ?? ""}`.toLocaleLowerCase().includes(needle);
              }).map((s) => (
                <MenuPanelItem key={s.id} className="resume-item"
                  onClick={() => {
                    p.onImportSession(resumeProv, s.id, s.title, s.projectRoot);
                    setResumeOpen(false);
                  }}>
                  <span className="resume-title">{s.title}</span>
                  {s.projectRoot && <span className="resume-project">{s.projectRoot.split("/").filter(Boolean).slice(-1)[0]}</span>}
                  <span className="resume-date">
                    {dayText(s.mtime)} · {clockText(s.mtime)}
                  </span>
                </MenuPanelItem>
              ))}
            </div>
          </MenuPanelContent>
        </Popover>

      {projMenu && (
        <ProjectStyleMenu onProjectSettings={p.onProjectSettings}
          key={projMenu.root}
          root={projMenu.root}
          meta={p.projMeta[projMenu.root]}
          onSetMeta={p.onSetMeta}
          onClose={() => setProjMenu(null)}
          anchor={projMenu.anchor}
        />
      )}
      </ShadcnSidebar>
    </SidebarProvider>
  );
}

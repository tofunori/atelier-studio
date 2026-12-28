// Modèle PUR de la colonne de gauche (« Sommaire », 2026-12-28) : une seule
// liste, les chats sous leur projet. Aucune dépendance React ni DOM ; les
// règles sont testées dans sideColumnModel.test.ts.
import { isDiscussionContext } from "../../lib/discussions";
import { delegatedChildrenByParent } from "../../lib/threadLinks";
import type { Thread } from "../../lib/ws";

/** Clé du groupe des chats qui n'appartiennent à aucun projet. */
export const DISCUSSIONS = "@discussions";

/** Chats montrés sous un projet avant « N de plus ». */
export const CHATS_VISIBLE = 6;

export type SideGroup = {
  /** racine du projet, ou DISCUSSIONS */
  key: string;
  kind: "project" | "discussions";
  open: boolean;
  /** chats à montrer, dans l'ordre ; vide tant que le groupe est replié */
  threads: Thread[];
  /** tous les fils du groupe hors épinglés, fils délégués compris */
  members: Thread[];
  /** chats que « N de plus » garde (sans leurs fils) */
  hidden: Thread[];
  /** la liste dépasse la limite : elle peut se raccourcir */
  long: boolean;
  /** le projet a des chats, mais ils sont tous épinglés plus haut */
  allPinned: boolean;
};

export type SideColumnModel = {
  pinned: Thread[];
  groups: SideGroup[];
  /** fils délégués rangés sous leur parent, dans l'ordre de lancement */
  childrenByParent: Map<string, Thread[]>;
  /** ordre exact des chats à l'écran, sans doublon : base du Maj-clic (les
   *  fils rangés sous leur parent n'y entrent pas) */
  visibleThreadIds: string[];
};

export type SideColumnInput = {
  projects: readonly string[];
  activeProject: string | null;
  activeId: string | null;
  threads: readonly Thread[];
  favorites: readonly string[];
  threadOrder: "recent" | "manual";
  /** groupes dépliés */
  open: Readonly<Record<string, boolean>>;
  /** groupes dont on a demandé toute la liste */
  more: ReadonlySet<string>;
};

export function threadRoot(thread: Thread): string {
  return typeof (thread as { projectRoot?: unknown }).projectRoot === "string" ? thread.projectRoot : "";
}

/** Groupe où se range un chat, ou le projet donné par sa racine. */
export function groupKeyOf(root: string | null | undefined): string {
  return isDiscussionContext(root) ? DISCUSSIONS : root!;
}

function updatedTs(thread: Thread): number {
  const at = Date.parse(thread.updatedAt);
  return Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY;
}

const createdAt = (thread: Thread) =>
  (thread as { createdAt?: string }).createdAt ?? thread.updatedAt ?? "";

export function deriveSideColumn(input: SideColumnInput): SideColumnModel {
  const byId = new Map<string, Thread>();
  for (const thread of input.threads) if (!byId.has(thread.id)) byId.set(thread.id, thread);
  const threads = [...byId.values()];

  const byGroup = new Map<string, Thread[]>();
  for (const thread of threads) {
    const key = groupKeyOf(threadRoot(thread));
    const list = byGroup.get(key);
    if (list) list.push(thread);
    else byGroup.set(key, [thread]);
  }

  // Les fils délégués se rangent sous leur parent, dans le même projet que lui.
  const childrenByParent = new Map<string, Thread[]>();
  const nested = new Map<string, string>();
  for (const list of byGroup.values()) {
    for (const [parent, children] of delegatedChildrenByParent(list)) {
      childrenByParent.set(parent, children);
      for (const child of children) nested.set(child.id, parent);
    }
  }

  // Un parent prend la dernière activité de ses fils : il remonte quand l'un
  // d'eux travaille ou rend compte.
  const activity = new Map(threads.map((thread) => [
    thread.id,
    Math.max(updatedTs(thread), ...(childrenByParent.get(thread.id) ?? []).map(updatedTs)),
  ]));
  const ordered = input.threadOrder === "manual"
    ? (a: Thread, b: Thread) => createdAt(a).localeCompare(createdAt(b))
    : (a: Thread, b: Thread) => activity.get(b.id)! - activity.get(a.id)!;

  // Épinglés : de tous les projets, dans l'ordre choisi. Un chat épinglé n'est
  // pas répété sous son projet ; un fil épinglé reste aussi sous son parent.
  const pinned = [...new Set(input.favorites)]
    .map((id) => byId.get(id))
    .filter((thread): thread is Thread => !!thread);
  const pinnedIds = new Set(pinned.map((thread) => thread.id));

  // Le chat ouvert reste trouvable : son parent tient lieu de chat ouvert
  // quand il est rangé dessous.
  const activeRow = input.activeId ? nested.get(input.activeId) ?? input.activeId : null;

  // Un chat ouvert dont le projet n'est plus dans la liste garde le sien, le
  // temps qu'il est à l'écran.
  const keys = [...new Set(input.projects.filter((root) => !isDiscussionContext(root)))];
  const active = input.activeId ? byId.get(input.activeId) : undefined;
  for (const root of [input.activeProject, active && threadRoot(active)]) {
    const key = groupKeyOf(root);
    if (key !== DISCUSSIONS && !keys.includes(key)) keys.push(key);
  }

  const groups = [...keys, DISCUSSIONS].map((key): SideGroup => {
    const all = byGroup.get(key) ?? [];
    const rows = all.filter((thread) => !pinnedIds.has(thread.id) && !nested.has(thread.id)).sort(ordered);
    const members = all.filter((thread) => !pinnedIds.has(nested.get(thread.id) ?? thread.id));
    // Un seul chat de trop prendrait la place de la rangée qui l'annonce.
    const long = rows.length > CHATS_VISIBLE + 1;
    const cut = !long || input.more.has(key) ? rows.length : CHATS_VISIBLE;
    const open = input.open[key] ?? false;
    const missing = rows.slice(cut).find((thread) => thread.id === activeRow);
    const list = missing ? [...rows.slice(0, cut), missing] : rows.slice(0, cut);
    return {
      key,
      kind: key === DISCUSSIONS ? "discussions" : "project",
      open,
      threads: open ? list : [],
      members,
      hidden: rows.slice(cut).filter((thread) => thread !== missing),
      long,
      allPinned: rows.length === 0 && all.some((thread) => pinnedIds.has(thread.id)),
    };
  });

  return {
    pinned,
    groups,
    childrenByParent,
    visibleThreadIds: [
      ...pinned.map((thread) => thread.id),
      ...groups.flatMap((group) => group.threads.map((thread) => thread.id)),
    ],
  };
}

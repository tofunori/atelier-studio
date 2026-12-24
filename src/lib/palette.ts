import { fold, score, termsOf, type Scored } from "./fileSearch";

export type PaletteSection = "recents" | "actions" | "layout" | "surfaces" | "fichiers" | "chats" | "references";

export type PaletteItem = {
  id: string;
  label: string;
  /** Ce qui situe la rangée, écrit juste après le nom : dossier, projet, auteurs. */
  hint?: string;
  /** Mots que la recherche retrouve, jamais écrits dans la rangée. */
  keywords?: string;
  /** Raccourci clavier réel (« mod+1 »), seul contenu admis au bord droit. */
  shortcut?: string;
  /** Fournisseur de la conversation, pour son icône. */
  provider?: string;
  section: PaletteSection;
  /** Proposée avant toute frappe. */
  start?: boolean;
  run: () => void;
};

type PaletteThread = {
  id: string;
  title: string;
  provider: string;
  projectRoot?: string;
};

type PaletteZoteroItem = {
  key: string;
  title: string;
  creators?: string;
  year?: string;
  citeKey?: string;
};

export type PaletteContext = {
  files: string[];
  /** Derniers fichiers modifiés, le plus récent d'abord. */
  recentFiles?: string[];
  threads: PaletteThread[];
  zotero?: PaletteZoteroItem[];
  t: (key: any, vars?: Record<string, string | number | null | undefined>) => string;
  actions: {
    newChat: () => void;
    openResume: () => void;
    switchSurface: (surface: "atelier" | "browser" | "terminal" | "git" | "biblio") => void;
    setLayout: (layout: "chat" | "split" | "atelier") => void;
    openSettings: () => void;
    /** accueil des projets (⇧⌘P) */
    allProjects?: () => void;
    /** visite guidée (Réglages › Environnement aussi) */
    guidedTour?: () => void;
    retitleAll: () => void;
    nextTheme: () => void;
    openFile: (rel: string) => void;
    openThread: (threadId: string, projectRoot?: string) => void;
    selectZotero: (key: string) => void;
  };
};

/** Rangées connues d'avance (commandes, surfaces, chats, références). */
export function searchItems(query: string, items: readonly PaletteItem[]): Scored<PaletteItem>[] {
  const terms = termsOf(query);
  return items
    .filter((item) => item.section !== "recents")
    .map((item) => ({ item, score: score(terms, fold(item.label), fold(item.keywords ?? item.hint ?? "")) }))
    .filter((entry) => entry.score > 0);
}

/** Nom du dossier d'un chemin, sans le nom du fichier. */
const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");

/** La rangée d'un fichier : son nom, puis son dossier. */
export function fileItem(file: string, { actions }: Pick<PaletteContext, "actions">): PaletteItem {
  return {
    id: `file:${file}`,
    label: file.split("/").pop() || file,
    hint: folderOf(file) || undefined,
    section: "fichiers",
    run: () => actions.openFile(file),
  };
}

export function buildItems(ctx: PaletteContext): PaletteItem[] {
  const { t, actions } = ctx;
  const actionItems: PaletteItem[] = [
    {
      id: "action:new-chat",
      start: true,
      label: t("palette.action.new-chat"),
      keywords: t("palette.hint.chat"),
      section: "actions",
      run: actions.newChat,
    },
    {
      id: "action:resume",
      start: true,
      label: t("palette.action.resume-session"),
      keywords: t("palette.hint.session"),
      section: "actions",
      run: actions.openResume,
    },
    ...(actions.allProjects
      ? [{
          id: "action:all-projects",
          start: true,
          label: t("projects.all"),
          shortcut: "mod+shift+P",
          section: "actions" as const,
          run: actions.allProjects,
        }]
      : []),
    {
      id: "action:settings",
      start: true,
      label: t("palette.action.settings"),
      keywords: t("palette.hint.app"),
      section: "actions",
      run: actions.openSettings,
    },
    {
      id: "action:next-theme",
      label: t("palette.action.next-theme"),
      keywords: t("palette.hint.theme"),
      section: "actions",
      run: actions.nextTheme,
    },
    {
      id: "action:retitle",
      label: t("palette.action.retitle"),
      keywords: t("palette.hint.sidecar"),
      section: "actions",
      run: actions.retitleAll,
    },
    ...(actions.guidedTour
      ? [{
          id: "action:guided-tour",
          label: t("tour.row"),
          keywords: t("palette.hint.app"),
          section: "actions" as const,
          run: actions.guidedTour,
        }]
      : []),
  ];

  // Mêmes noms que les deux boutons du coin ; « plein écran » les retrouve.
  const layoutItems: PaletteItem[] = ([
    ["chat", "layout.panel-hide", "mod+1"],
    ["split", "palette.action.layout-split", "mod+0"],
    ["atelier", "layout.panel-expand", "mod+2"],
  ] as const).map(([layout, labelKey, shortcut]) => ({
    id: `layout:${layout}`,
    label: t(labelKey),
    keywords: `${t(`palette.hint.layout-${layout}`)} layout`,
    shortcut,
    section: "layout",
    start: true,
    run: () => actions.setLayout(layout),
  }));

  const surfaceItems: PaletteItem[] = ([
    ["atelier", "atelier.gallery-title"],
    ["browser", "atelier.browser"],
    ["terminal", "atelier.terminal"],
    ["git", "atelier.git"],
    ["biblio", "atelier.biblio"],
  ] as const).map(([surface, labelKey]) => ({
    id: `surface:${surface}`,
    label: t(labelKey),
    keywords: t("palette.hint.surface"),
    section: "surfaces",
    run: () => actions.switchSurface(surface),
  }));

  const recentItems = (ctx.recentFiles ?? []).slice(0, 4)
    .map((file) => ({ ...fileItem(file, ctx), section: "recents" as const, start: true }));

  // Le projet ne se dit que s'il y en a plusieurs : répété à chaque rangée,
  // il n'apprend rien.
  const manyProjects = new Set(ctx.threads.map((thread) => thread.projectRoot ?? "")).size > 1;
  const threadItems: PaletteItem[] = ctx.threads.map((thread) => ({
    id: `chat:${thread.id}`,
    label: thread.title || thread.id,
    hint: manyProjects ? thread.projectRoot?.split("/").filter(Boolean).pop() : undefined,
    keywords: thread.provider,
    provider: thread.provider,
    section: "chats",
    run: () => actions.openThread(thread.id, thread.projectRoot),
  }));

  const zoteroItems: PaletteItem[] = (ctx.zotero ?? []).map((item) => ({
    id: `reference:${item.key}`,
    label: item.title || item.key,
    hint: [item.creators, item.year].filter(Boolean).join(", ") || undefined,
    keywords: [item.creators, item.year, item.citeKey ? `@${item.citeKey}` : null].filter(Boolean).join(" "),
    section: "references",
    run: () => actions.selectZotero(item.key),
  }));

  return [...recentItems, ...actionItems, ...layoutItems, ...surfaceItems, ...threadItems, ...zoteroItems];
}

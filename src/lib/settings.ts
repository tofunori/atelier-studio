import type { ClockFormat } from "./dateText";
import type { ProjectFolders } from "./projectFolders";
import { CONSIGNES_LIVREES, type Consigne } from "./consignes";
import type { Specialiste } from "./specialistes";
import { replaceRetiredModel } from "./modelCatalog";
import { RETIRED_AGENTS } from "./providers";

export type ProviderId = string;

// vue active du panneau latéral (barre d'activité) — "highlights" arrive
// fonctionnellement au lot 2, seul le placeholder existe pour l'instant
export type ViewId = "chats" | "highlights" | "automations";

/** Vue de la transcription — façon Claude Code desktop (sélecteur du header). */
export type TranscriptView = "normal" | "reflexion" | "detaille" | "resume";

export type Settings = {
  defaultProvider: ProviderId;
  defaultModel: Record<string, string>;
  defaultEffort: Record<string, string>;
  defaultPermissionMode: string;
  threadOrder: "recent" | "manual";
  chatSeals?: Record<string, string>;
  chatFontSize: number;
  chatWidth: number;
  chatLineHeight: number;
  /** Thème sombre : éclaircissement du fond du code (cellules du cahier),
   *  en % de la couleur du texte mêlée au fond de la page. 0 = comme la page. */
  codeContrast?: number;
  galleryPath: string;
  galleryExts: string; // extensions par défaut de la galerie ("" = liste intégrée)
  galleryExtsByProject: Record<string, string>; // racine projet -> extensions
  autoRefreshAtelier: boolean;
  /** Recette des fichiers produits (`<fichier>.prov.json`), lue par le
   * runtime au début de chaque tour. Éteinte par défaut tant qu'elle n'a pas
   * été essayée (audit du 2026-10-18) ; le runtime ne l'allume que sur un
   * `true` explicite. */
  recipes: boolean;
  enableAppSnap: boolean;
  appSnapPlaySound: boolean;
  autoReview: {
    enabled: boolean;
    provider: ProviderId;
    model: string;
    effort: string;
    trigger: "always" | "files-changed" | "manual";
    autofix: boolean;
  };
  language: "fr" | "en" | "system";
  theme: "dark" | "light" | "system";
  themePreset: string;
  accentColor: string;
  bgColor: string;
  fgColor: string;
  uiFont: string;
  codeFont: string;
  density: "compact" | "comfortable" | "spacious";
  baseFontSize: number;
  fontSmoothing: boolean;
  streamFade: boolean;
  timeFormat: ClockFormat;
  /** Héritée (2026-08-21) : remplacée par `transcriptView` — conservée pour que
   * les miroirs disque/localStorage existants restent valides, plus consommée. */
  thinkingCollapsed: boolean;
  /** Vue de la transcription (sélecteur du header de conversation) :
   * normal = une ligne par étape, outils et pensées derrière elle ;
   * reflexion = la pensée ouverte à sa place, une ligne par série d'outils ;
   * detaille = une rangée par action, pensées et diffs ouverts ;
   * resume = une ligne par étape, sans la pensée. */
  transcriptView: TranscriptView;
  /** Horodatage début → fin sur les lignes durables du transcript (défaut off). */
  displayTimestamps: boolean;
  customModels: { provider: ProviderId; id: string }[];
  modelEfforts: Record<string, string>; // "provider:modelId" -> effort
  favoriteModels: Record<string, string[]>; // provider -> ids visibles dans le picker compact
  webSearch: boolean;
  additionalDirectories: string;
  projectFolders: Record<string, ProjectFolders>;
  providerOrder: ProviderId[]; // ordre du picker ([] = ordre du catalogue)
  hiddenProviders: ProviderId[]; // masqués du picker (le provider du thread actif reste visible)
  activeView: ViewId;
  railMoreOpen: boolean; // rail : section « Autres surfaces » dépliée (la surface active reste toujours visible)
  /** Catalogue des consignes de réponse (le fil actif en porte une copie). */
  consignes: Consigne[];
  /** Modèle qui reformule les consignes (bouton de l'éditeur). */
  consignesAssist: { provider: string; model: string };
  /** Modèle qui cherche, dans un article, la phrase que cite un Word. */
  phraseAssist: { provider: string; model: string };
  /** Spécialistes (Réglages › Spécialistes) ; le fil porte une copie du sien.
   *  Lus aussi par le backend dans settings.json (bloc de contexte, MCP). */
  specialistes: Specialiste[];
  /** Mémoire de projet (Réglages › Mémoire). Lue aussi par le backend :
   *  `injection` met les souvenirs utiles en tête du message (coupée par
   *  défaut tant qu'elle n'a pas été essayée, audit du 2026-10-18),
   *  `extraction` propose des souvenirs en fin de tour (coupée par défaut). */
  memoire: { injection: boolean; extraction: boolean };
};

export const DEFAULT_SETTINGS: Settings = {
  defaultProvider: "claude",
  // Défaut d'un profil NEUF (2026-11-15, audit « nouvel utilisateur ») : un
  // modèle et un effort qui tiennent dans un abonnement d'entrée de gamme.
  // Opus · 1M en xhigh reste un choix d'un clic dans le sélecteur. Un profil
  // existant garde ses valeurs enregistrées : aucune promotion ne l'accompagne.
  defaultModel: { claude: "claude-sonnet-5-6", codex: "gpt-5.6-sol" },
  defaultEffort: { claude: "high", codex: "medium", opencode: "medium" },
  defaultPermissionMode: "acceptEdits",
  threadOrder: "recent",
  chatFontSize: 13.5,
  chatWidth: 760,
  chatLineHeight: 1.7,
  codeContrast: 9,
  galleryPath: "", // vide = galerie embarquée (gallery/ du repo ou ressource bundlée)
  galleryExts: "",
  galleryExtsByProject: {},
  autoRefreshAtelier: true,
  recipes: false,
  enableAppSnap: false,
  appSnapPlaySound: true,
  autoReview: { enabled: false, provider: "codex", model: "gpt-5.5", effort: "high", trigger: "files-changed", autofix: false },
  language: "system",
  theme: "dark",
  themePreset: "atelier",
  accentColor: "",
  bgColor: "",
  fgColor: "",
  uiFont: "",
  codeFont: "",
  density: "comfortable",
  baseFontSize: 15,
  fontSmoothing: true,
  streamFade: true,
  timeFormat: "system",
  // Repliée par défaut (demande Thierry 2026-08-21) : fenêtre de 3 lignes,
  // le flux complet reste à un clic.
  thinkingCollapsed: true,
  transcriptView: "normal",
  displayTimestamps: false,
  customModels: [],
  modelEfforts: {},
  favoriteModels: {},
  webSearch: false,
  additionalDirectories: "",
  projectFolders: {},
  providerOrder: [],
  hiddenProviders: [],
  activeView: "chats",
  railMoreOpen: false,
  consignes: CONSIGNES_LIVREES,
  consignesAssist: { provider: "codex", model: "gpt-5.6-sol" },
  phraseAssist: { provider: "claude", model: "claude-sonnet-5-6" },
  specialistes: [],
  memoire: { injection: false, extraction: false },
};

const KEY = "atelier-studio.settings";
const LEGACY_FAVORITE_MODELS_KEY = "atelier-studio.favModels";
const CLAUDE_DEFAULTS_MIGRATION_KEY = "atelier-studio.defaults.claude-opus-5-1m";
/** Cible des deux promotions Claude historiques (Sonnet 5 puis Opus 5 → Opus
 * courant · 1M). Figée ici : elles suivent un ANCIEN défaut enregistré et ne
 * doivent pas se mettre à viser le défaut des profils neufs quand il change. */
const CLAUDE_PROMOTED_FROM_OLD_DEFAULT = "claude-opus-5-6[1m]";
const DEFAULT_MIGRATIONS_KEY = "atelier-studio.defaults.applied";

/** Promotions de défauts déjà appliquées à CE profil, par id. */
function appliedMigrations(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(DEFAULT_MIGRATIONS_KEY) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

/**
 * Promotions de défauts — le seul mécanisme par lequel un défaut modifié dans
 * le code atteint un profil DÉJÀ enregistré.
 *
 * `loadSettings` fusionne `{...DEFAULT_SETTINGS, ...stored}` : `stored` gagne,
 * volontairement, sinon chaque mise à jour écraserait les choix de
 * l'utilisateur. Conséquence : changer `DEFAULT_SETTINGS` n'a AUCUN effet sur
 * une installation existante — c'est réservé aux profils neufs.
 *
 * Une promotion ne s'applique donc que si la valeur stockée vaut EXACTEMENT
 * l'ancien défaut : on remplace un héritage, jamais un choix explicite. Elle ne
 * tourne qu'une fois, son id étant retenu dans DEFAULT_MIGRATIONS_KEY.
 *
 * Ajouter un cas ici plutôt qu'un drapeau dédié (cf.
 * CLAUDE_DEFAULTS_MIGRATION_KEY, antérieur à ce mécanisme).
 */
const DEFAULT_MIGRATIONS: {
  id: string;
  /** `hasLocal` : le stockage local contenait des réglages AVANT toute
   * promotion de ce boot (faux pour une webview vierge). */
  promote: (stored: Partial<Settings>, ctx: { hasLocal: boolean }) => Partial<Settings>;
}[] = [
  {
    // 2026-08-13 : le défaut de taille du chat passe de 15 à 13.5 (cohérence
    // typographique). Sans cette promotion, un profil créé avant garde 15 pour
    // toujours et le nouveau défaut reste invisible.
    id: "2026-08-13.chat-font-13_5",
    promote: (stored) => (stored.chatFontSize === 15 ? { chatFontSize: 13.5 } : {}),
  },
  {
    // 2026-08-15 (plan 063, finding SEC-05) : le défaut de mode de permission
    // passe de bypassPermissions (aucune barrière) à acceptEdits. Un profil
    // dont la valeur stockée vaut encore l'ancien défaut ne l'a jamais changé
    // volontairement (le sélecteur n'offre pas d'autre moyen de revenir à
    // bypassPermissions que de le choisir explicitement après cette promotion) ;
    // on le fait suivre. Un choix explicite ultérieur de bypassPermissions
    // reste possible et sera respecté (promotion ponctuelle, jamais rejouée).
    id: "2026-08-15.default-permission-mode-accept-edits",
    promote: (stored) => (stored.defaultPermissionMode === "bypassPermissions" ? { defaultPermissionMode: "acceptEdits" } : {}),
  },
  {
    // 2026-08-21 : le raisonnement s'affiche replié par défaut (fenêtre de 6
    // lignes). Le réglage est né quelques heures plus tôt avec `false` : tout
    // profil ayant enregistré ses réglages entre les deux (changer de modèle
    // suffit — l'objet entier est réécrit) garde `false` pour toujours sans
    // cette promotion. Un profil qui a explicitement décoché la case APRÈS
    // cette promotion la conserve : elle ne tourne qu'une fois.
    // `-v3` : v1 s'est marquée appliquée sans écrire sa valeur (bug du
    // mécanisme) ; v2 a été consommée pendant un boot où le miroir disque
    // settings.json écrasait encore les promotions (corrigé par
    // bootPromotions). Chaque id grillé par une fenêtre de bug exige le
    // suivant, sinon les profils touchés gardent l'ancien défaut à vie.
    id: "2026-08-21.thinking-collapsed-by-default-v3",
    promote: (stored) => (stored.thinkingCollapsed === false ? { thinkingCollapsed: true } : {}),
  },
  {
    // 2026-09-25 (demande de Thierry) : le défaut Claude passe d'Opus 5 · 1M à
    // Opus 5.5 · 1M. Seuls les anciens défauts hérités suivent ; un autre
    // modèle choisi explicitement (Opus 4.8, Fable…) reste en place.
    id: "2026-09-25.claude-default-opus-5-5-1m",
    promote: (stored) => {
      // Rien d'enregistré = profil neuf : il prend le défaut courant tel quel.
      const claude = stored.defaultModel?.claude;
      const inherited = !!claude && ["claude-opus-5[1m]", "claude-opus-5", "claude-sonnet-5", "claude-sonnet-5[1m]"].includes(claude);
      return inherited
        ? { defaultModel: { ...DEFAULT_SETTINGS.defaultModel, ...stored.defaultModel, claude: CLAUDE_PROMOTED_FROM_OLD_DEFAULT } }
        : {};
    },
  },
  {
    // 2026-10-18 (audit de maturité, problème 17) : la recette .prov.json,
    // née allumée le jour même (#53), s'éteint tant que Thierry ne l'a pas
    // essayée — elle déposait des sidecars à chemins absolus dans les dépôts
    // de thèse, y compris pour des changements qui n'étaient pas de l'agent.
    // Un `true` stocké ne se distingue pas d'un choix : tout le miroir est
    // réécrit à chaque réglage, et l'interrupteur valait `true` dès sa
    // naissance. Seul un double basculement (couper puis rallumer) dans les
    // quelques heures entre #53 et ce correctif aurait pu l'exprimer ; on le
    // tient pour hérité. Un `false` explicite reste ; une remise en marche
    // après cette promotion est respectée (promotion ponctuelle).
    // Un stockage local VIDE (webview vierge : mise à jour, reset WebKit) ne
    // promeut rien : le marqueur de migration a disparu avec lui, et le miroir
    // disque qui arrive ensuite porte peut-être un `true` choisi APRÈS cette
    // promotion. Un profil neuf a déjà le défaut `false`.
    id: "2026-10-18.recipes-off-until-tried",
    promote: (stored, { hasLocal }) => (hasLocal && stored.recipes !== false ? { recipes: false } : {}),
  },
  {
    // 2026-10-18 (audit de maturité, problème 24) : le rappel des souvenirs,
    // né allumé avec #54 le même jour, s'éteint tant que Thierry ne l'a pas
    // essayé — il partait dans chaque tour, automatisations comprises, sans
    // paraître dans le reçu « Contexte du tour ». Même raisonnement que la
    // recette : un `true` stocké est tenu pour hérité, un `false` explicite
    // reste, une remise en marche après cette promotion est respectée.
    // L'extraction (coupée dès l'origine) n'est pas touchée : la fusion du
    // boot (withBootPromotions) n'applique que la clé `injection`. Stockage
    // local vide : rien n'est promu, comme pour la recette.
    id: "2026-10-18.memory-injection-off-until-tried",
    promote: (stored, { hasLocal }) => (hasLocal && stored.memoire?.injection !== false
      ? { memoire: { ...DEFAULT_SETTINGS.memoire, ...stored.memoire, injection: false } }
      : {}),
  },
];

function promoteDefaults(stored: Partial<Settings>): Partial<Settings> {
  const applied = appliedMigrations();
  const pending = DEFAULT_MIGRATIONS.filter((migration) => !applied.has(migration.id));
  if (!pending.length) return {};
  let promoted: Partial<Settings> = {};
  // Webview vierge : le miroir disque, qui arrive ensuite, fait foi.
  const ctx = { hasLocal: Object.keys(stored).length > 0 };
  for (const migration of pending) {
    promoted = { ...promoted, ...migration.promote({ ...stored, ...promoted }, ctx) };
    applied.add(migration.id);
  }
  // Le marquage vaut pour TOUTES les promotions examinées, y compris celles qui
  // n'ont rien changé : une valeur déjà personnalisée ne doit pas être
  // réexaminée au prochain démarrage. Un stockage en échec ne doit PAS faire
  // échouer le chargement (le catch de loadSettings retomberait sur les défauts
  // et effacerait tous les réglages) — au pire la promotion sera réexaminée.
  try {
    localStorage.setItem(DEFAULT_MIGRATIONS_KEY, JSON.stringify([...applied]));
  } catch {}
  return promoted;
}

/** Migre les modèles Claude retirés du catalogue (anciens Fable, Opus,
 * Sonnet et Haiku, voir RETIRED_CLAUDE_MODELS) vers leur remplaçant, partout où un choix est
 * enregistré : défaut, favoris (sans doublon), efforts par modèle, relecture
 * automatique, reformulation des consignes, phrase citée. Un agent retiré d'Atelier y rend la
 * place au choix d'un profil neuf. Idempotente, et rend le MÊME objet
 * quand rien ne change : elle passe au chargement ET sur chaque miroir disque
 * (qui fait foi après le boot et ramènerait sinon les anciens ids). */
export function migrateRetired<T extends Partial<Settings>>(s: T): T {
  const swap = (provider: string | undefined, model: string | undefined) =>
    provider && model ? replaceRetiredModel(provider, model) : model;
  const gone = (provider: string | undefined) => RETIRED_AGENTS.includes(provider ?? "");
  const patch: Partial<Settings> = {};
  if (gone(s.defaultProvider)) patch.defaultProvider = DEFAULT_SETTINGS.defaultProvider;
  const claudeDefault = s.defaultModel?.claude;
  const nextDefault = swap("claude", claudeDefault);
  if (s.defaultModel && nextDefault !== claudeDefault) {
    patch.defaultModel = { ...s.defaultModel, claude: nextDefault as string };
  }
  const favs = s.favoriteModels?.claude;
  if (s.favoriteModels && Array.isArray(favs)) {
    const nextFavs = [...new Set(favs.map((id) => replaceRetiredModel("claude", id)))];
    if (nextFavs.length !== favs.length || nextFavs.some((id, i) => id !== favs[i])) {
      patch.favoriteModels = { ...s.favoriteModels, claude: nextFavs };
    }
  }
  if (s.modelEfforts) {
    let changed = false;
    const nextEfforts: Record<string, string> = {};
    for (const [key, effort] of Object.entries(s.modelEfforts)) {
      const nextKey = key.startsWith("claude:")
        ? "claude:" + replaceRetiredModel("claude", key.slice("claude:".length))
        : key;
      if (nextKey !== key) changed = true;
      // L'effort déjà choisi pour le remplaçant prime sur celui de l'ancien id.
      if (nextKey === key || !(nextKey in s.modelEfforts)) nextEfforts[nextKey] = effort;
    }
    if (changed) patch.modelEfforts = nextEfforts;
  }
  const review = s.autoReview;
  if (review && gone(review.provider)) {
    const { provider, model, effort } = DEFAULT_SETTINGS.autoReview;
    patch.autoReview = { ...review, provider, model, effort };
  } else if (review && swap(review.provider, review.model) !== review.model) {
    patch.autoReview = { ...review, model: swap(review.provider, review.model) as string };
  }
  for (const key of ["consignesAssist", "phraseAssist"] as const) {
    const assist = s[key];
    if (assist && gone(assist.provider)) {
      patch[key] = DEFAULT_SETTINGS[key];
    } else if (assist && swap(assist.provider, assist.model) !== assist.model) {
      patch[key] = { ...assist, model: swap(assist.provider, assist.model) as string };
    }
  }
  return Object.keys(patch).length ? { ...s, ...patch } : s;
}

export function loadSettings(): Settings {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    // GPT-5.5 était l'ancien défaut Codex. Le migrer vers le nouveau défaut
    // demandé; les autres choix explicites restent intacts.
    const storedDefaultModel = {
      ...stored.defaultModel,
      ...(stored.defaultModel?.codex === "gpt-5.5" ? { codex: DEFAULT_SETTINGS.defaultModel.codex } : {}),
    };
    const storedDefaultEffort = { ...stored.defaultEffort };
    // Migration ponctuelle : promouvoir l'ancien défaut Sonnet vers Opus 5
    // 1M, sans écraser un modèle Claude choisi explicitement auparavant.
    const hadDefaultClaude = stored.defaultModel?.claude;
    const isPreviousClaudeDefault = hadDefaultClaude === "claude-sonnet-5"
      || hadDefaultClaude === "claude-sonnet-5[1m]";
    if (localStorage.getItem(CLAUDE_DEFAULTS_MIGRATION_KEY) !== "1" && isPreviousClaudeDefault) {
      storedDefaultModel.claude = CLAUDE_PROMOTED_FROM_OLD_DEFAULT;
      localStorage.setItem(CLAUDE_DEFAULTS_MIGRATION_KEY, "1");
    }
    // migration : ancienne clé de taille de police
    const legacyFs = localStorage.getItem("atelier-studio.chatFontSize");
    const legacyFavoriteModels: Record<string, string[]> = {};
    try {
      const legacy = JSON.parse(localStorage.getItem(LEGACY_FAVORITE_MODELS_KEY) ?? "[]");
      if (Array.isArray(legacy)) {
        for (const entry of legacy) {
          if (typeof entry !== "string") continue;
          const separator = entry.indexOf(":");
          if (separator <= 0 || separator === entry.length - 1) continue;
          const provider = entry.slice(0, separator);
          const model = entry.slice(separator + 1);
          legacyFavoriteModels[provider] = [...new Set([...(legacyFavoriteModels[provider] ?? []), model])];
        }
      }
    } catch {}
    // Une promotion se marque « appliquée » dès le premier chargement : si sa
    // VALEUR n'est pas réécrite dans le stockage, elle est perdue au
    // redémarrage suivant (le stocké, resté à l'ancien défaut, regagne) et la
    // migration ne se rejoue jamais. Vécu le 2026-08-21 sur
    // `thinkingCollapsed`, qui redevenait `false` à chaque relance.
    const promoted = promoteDefaults(stored);
    const settings = migrateRetired({
      ...DEFAULT_SETTINGS,
      ...(legacyFs ? { chatFontSize: Number(legacyFs) } : {}),
      ...stored,
      // après `stored` : une promotion ne vaut que face à un ancien défaut hérité
      ...promoted,
      defaultModel: {
        ...DEFAULT_SETTINGS.defaultModel,
        ...storedDefaultModel,
        ...(promoted.defaultModel?.claude ? { claude: promoted.defaultModel.claude } : {}),
      },
      autoReview: { ...DEFAULT_SETTINGS.autoReview, ...(stored as any).autoReview },
      defaultEffort: { ...DEFAULT_SETTINGS.defaultEffort, ...storedDefaultEffort },
      customModels: stored.customModels ?? [],
      modelEfforts: stored.modelEfforts ?? {},
      specialistes: Array.isArray(stored.specialistes) ? stored.specialistes : [],
      // après `stored` : la promotion de l'injection (2026-10-18) doit gagner.
      memoire: { ...DEFAULT_SETTINGS.memoire, ...(stored as any).memoire, ...promoted.memoire },
      favoriteModels: stored.favoriteModels && typeof stored.favoriteModels === "object"
        ? stored.favoriteModels
        : legacyFavoriteModels,
      // La vue latérale est un état de session : un démarrage à froid revient
      // toujours aux conversations, même si l'app a été quittée sur Highlights.
      activeView: "chats",
    });
    // La promotion n'a lieu qu'une fois : sa valeur doit donc être ÉCRITE tout
    // de suite, sinon le prochain démarrage relit l'ancien défaut sans que la
    // migration puisse se rejouer. Un échec d'écriture ne fait pas échouer le
    // chargement — au pire la valeur restera à promouvoir.
    if (Object.keys(promoted).length > 0) {
      // defaultModel promu : l'objet complet fusionné, pour que le merge du
      // boot (superficiel) ne perde pas les autres providers.
      lastBootPromotions = promoted.defaultModel ? { ...promoted, defaultModel: settings.defaultModel } : promoted;
      try {
        localStorage.setItem(KEY, JSON.stringify(settings));
      } catch {}
    } else if (Object.keys(stored).length === 0) {
      // Webview vierge : rien n'est promu, le miroir disque fera foi en entier.
      lastBootPromotions = {};
    }
    return settings;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/** Clés promues au chargement de CE boot. Le miroir disque settings.json
 * arrive APRÈS, par WebSocket, et « fait foi » : sans cette trace, il écrase
 * la promotion avec l'ancienne valeur — déjà marquée appliquée, elle ne se
 * rejouerait jamais (vécu 2026-08-21 : thinkingCollapsed retombait à false à
 * chaque relance malgré deux correctifs). Le merge du boot doit la faire
 * gagner UNE fois ; le miroir se met ensuite à jour tout seul. */
let lastBootPromotions: Partial<Settings> = {};
export function bootPromotions(): Partial<Settings> {
  return lastBootPromotions;
}

/** Applique les promotions de ce boot par-dessus une fusion avec le miroir
 * disque. `memoire` est fusionné clé par clé : la promotion du 2026-10-18 ne
 * porte que sur `injection`, et ne doit pas écraser l'`extraction` du disque. */
export function withBootPromotions<T extends Partial<Settings>>(merged: T): T {
  const promoted = lastBootPromotions;
  const result: T = { ...merged, ...promoted };
  if (promoted.memoire) {
    result.memoire = { ...DEFAULT_SETTINGS.memoire, ...merged.memoire, injection: promoted.memoire.injection };
  }
  return result;
}

export function saveSettings(s: Settings) {
  localStorage.setItem(KEY, JSON.stringify(s));
}

// Ordre d'affichage des niveaux d'effort — le slider du composer pose un axe
// « Plus rapide » (gauche) → « Plus intelligent » (droite), donc la liste DOIT
// être croissante.
//
// Les providers ACP annoncent leur propre ordre et rien ne le contraint : côté
// Rust, `grok.rs` documente explicitement « L'ordre est celui annoncé par Grok
// — jamais trié ». Grok liste du plus fort au plus faible, ce qui plaçait
// `xhigh` en deuxième position : curseur, remplissage et point d'accent se
// retrouvaient inversés alors que le libellé, lui, était juste.
//
// L'ordre d'un provider n'est pas un contrat d'affichage : on le normalise ici,
// une fois, pour tous les providers.

import type { ProviderInfo } from "./providers";

// "" = Auto (le CLI décide) — toujours en tête. Les échelles off/on (Kimi) et
// minimal→max (API, Codex, Grok) ne coexistent jamais ; les ranger dans la même
// table garde chacune monotone sans cas particulier à l'appel.
const EFFORT_RANK: Record<string, number> = {
  "": 0,
  off: 1,
  none: 1,
  minimal: 2,
  low: 3,
  medium: 4,
  on: 5,
  high: 5,
  xhigh: 6,
  max: 7,
  // Claude Code : cran terminal annoncé par claude.rs. Il vaut xhigh + le
  // réglage `ultracode` (orchestration multi-agents), donc il se range APRÈS
  // max sur l'axe rapide→intelligent, jamais avant.
  ultracode: 8,
};

const UNKNOWN_RANK = 90;

// Le nom d'un palier est celui que les CLI affichent, sans traduction : c'est
// sous ce nom que l'utilisateur le retrouve dans leurs messages et leur aide.
const EFFORT_NAMES: Record<string, string> = {
  none: "Off",
  // thinking Kimi : valeurs natives off/on (plan 046, décision 10)
  off: "Off",
  on: "On",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  ultracode: "Ultracode",
};

/** Nom affiché d'un palier, le même dans le chat, la question rapide et les
 *  réglages. Un palier inconnu garde l'identifiant annoncé par le CLI. Le
 *  palier vide n'a pas de nom ici : « Auto » dans le chat, « Par défaut » dans
 *  la table des modèles, il ne veut pas dire la même chose. */
export function effortName(level: string): string {
  return EFFORT_NAMES[level] ?? level;
}

/** Trie des niveaux d'effort du plus rapide au plus intelligent. Tri stable :
 *  un niveau inconnu du barème garde sa place relative, après les niveaux
 *  connus — on ne devine jamais où placer un palier qu'on ne comprend pas. */
export function sortEffortLevels(levels: string[]): string[] {
  return levels
    .map((level, index) => ({ level, index, rank: EFFORT_RANK[level] ?? UNKNOWN_RANK }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.level);
}

// Fournisseurs sans option "Auto" (le CLI ne propose pas de laisser le
// harnais décider) — Grok exige un palier explicite. Source de vérité
// unique : Chat.tsx et buildModelRows.ts (lot B1) importent tous deux cette
// liste plutôt que de la redéfinir, pour ne jamais diverger sur QUI a droit
// à l'option Auto.
const NO_AUTO_EFFORT = new Set(["grok"]);

/**
 * Paliers d'effort à proposer pour un fournisseur non-API, dérivés du
 * catalogue vivant (`efforts`, jamais préfixé de "" côté backend — voir
 * claude.rs/codex.rs/opencode.rs). "" = Auto (le CLI décide), toujours en
 * tête sauf pour NO_AUTO_EFFORT : sans lui, un modèle sans effort choisi
 * (valeur "" par défaut) n'a aucune option correspondante dans son menu.
 */
function effortOptionsFor(providerId: string, rawEfforts: string[]): string[] {
  if (NO_AUTO_EFFORT.has(providerId) && rawEfforts.length) return sortEffortLevels([...rawEfforts]);
  return sortEffortLevels(["", ...rawEfforts]);
}

const API_REASONING_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"];

/** Paliers proposés pour un modèle, les mêmes dans le chat et dans la question
 *  rapide. Un seul palier : il n'y a rien à régler, le contrôle s'efface. */
export function effortLevelsFor(
  info: Pick<ProviderInfo, "kind" | "efforts" | "modelReasoning"> | undefined,
  providerId: string,
  modelId: string,
): string[] {
  const meta = info?.modelReasoning?.[modelId];
  if (info?.kind !== "api") {
    // Thinking annoncé PAR MODÈLE par le harnais (Kimi : off/on seulement,
    // uniquement quand le modèle actif le supporte, plan 046). Absent =
    // contrôle masqué (1 seul niveau), jamais de niveaux inventés.
    if (Array.isArray(meta?.supported_efforts)) return sortEffortLevels(["", ...meta.supported_efforts]);
    // Catalogue pas encore chargé : [""] dégradé (Auto seul).
    return effortOptionsFor(providerId, info?.efforts ?? []);
  }
  const announced = meta?.supported_efforts ?? [];
  const levels = announced.length
    ? announced.filter((level) => API_REASONING_LEVELS.includes(level))
    : API_REASONING_LEVELS;
  return sortEffortLevels(["", ...(meta?.mandatory ? [] : ["none"]), ...levels]);
}

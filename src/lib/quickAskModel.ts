// Le Quick Ask suit le modèle du fil actif.
//
// Il gardait sinon un défaut codé en dur (grok-4.6) persisté dans
// `atelier-studio.qaSelection` : on travaillait avec GLM 5.3 Flash dans le
// chat et la question de côté partait chez Grok, sans qu'aucun écran ne le
// dise. Le choix du chat vit sous la clé écrite par Chat.tsx — on la relit à
// l'ouverture, le seul moment où ça compte.
import { effortLevelsFor } from "./effortOrder";
import type { ProviderInfo } from "./providers";

export type QaSelection = { provider: string; model: string; effort: string };

export function threadModelKey(threadId: string | null): string | null {
  return threadId ? "atelier-studio.modelSel.thread:" + threadId : null;
}

/** Une branche part avec le modèle et l'effort choisis dans sa source. */
export function copyThreadSelection(from: string, to: string): void {
  try {
    const chosen = localStorage.getItem(threadModelKey(from)!);
    if (chosen) localStorage.setItem(threadModelKey(to)!, chosen);
  } catch { /* stockage indisponible : la branche prend les réglages habituels */ }
}

/** Le choix modèle/effort du fil, tel que le chat l'a enregistré. */
export function chatSelection(raw: string | null): QaSelection | null {
  let parsed: Record<string, unknown> | null;
  try {
    parsed = JSON.parse(raw ?? "null") as Record<string, unknown> | null;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;

  const byProvider = parsed.byProvider as Record<string, { model?: string; effort?: string }> | undefined;
  if (byProvider && typeof byProvider === "object") {
    const provider = typeof parsed.activeProvider === "string" ? parsed.activeProvider : "";
    const entry = provider ? byProvider[provider] : undefined;
    if (!entry?.model) return null;
    return { provider, model: entry.model, effort: entry.effort ?? "" };
  }
  // Ancien objet plat, même migration que le chat (Chat.tsx).
  const flat = parsed as { provider?: string; model?: string; effort?: string };
  if (!flat.provider || !flat.model) return null;
  return { provider: flat.provider, model: flat.model, effort: flat.effort ?? "" };
}

/** Message `qaPromote` envoyé au runtime lorsqu'on promeut une conversation.
 *
 * `projectRoot` n'est pas cosmétique : le navigateur latéral ne liste que les
 * fils du projet ouvert, et l'exception « fil actif » gardait un fil promu à
 * la racine vide visible jusqu'au premier changement de chat — après quoi il
 * disparaissait de la liste tout en restant sur disque. */
export function qaPromotePayload(input: {
  qaId: string;
  newThreadId: string;
  title: string;
  activeProject: string | null;
}) {
  return {
    type: "qaPromote" as const,
    qaId: input.qaId,
    newThreadId: input.newThreadId,
    title: input.title,
    projectRoot: input.activeProject ?? "",
  };
}

export type QaDefaults = {
  defaultModels?: Record<string, string>;
  defaultEfforts?: Record<string, string>;
  modelEfforts?: Record<string, string>;
};

/** Point de départ chez un agent : ce que disent les réglages, sinon ce que
 *  l'agent annonce. L'effort est haut quand rien ne le dit et qu'il faut en
 *  choisir un : la question est courte, la réponse doit être juste. */
export function startingSelection(info: ProviderInfo, defaults: QaDefaults = {}, model?: string): QaSelection {
  const preferred = defaults.defaultModels?.[info.id] ?? "";
  const chosen = model ?? (info.models.includes(preferred) ? preferred : info.defaultModel || info.models[0] || "");
  const levels = effortLevelsFor(info, info.id, chosen);
  const saved = defaults.modelEfforts?.[`${info.id}:${chosen}`] ?? defaults.defaultEfforts?.[info.id];
  const effort = [saved, "", "high"].find((level) => level != null && levels.includes(level)) ?? levels[0] ?? "";
  return { provider: info.id, model: chosen, effort };
}

/** Le choix demandé, ramené à ce qui existe : un agent désinstallé laisse la
 *  place au premier qui répond, un modèle ou un effort disparu à celui de
 *  départ. Tant que rien n'est détecté, le choix passe tel quel. */
export function resolveSelection(wanted: QaSelection, catalog: ProviderInfo[], defaults: QaDefaults = {}): QaSelection {
  const info = catalog.find((candidate) => candidate.id === wanted.provider);
  if (!info) return catalog[0] ? startingSelection(catalog[0], defaults) : wanted;
  if (!info.models.includes(wanted.model)) return startingSelection(info, defaults);
  if (effortLevelsFor(info, info.id, wanted.model).includes(wanted.effort)) return wanted;
  return startingSelection(info, defaults, wanted.model);
}

import { providerName } from "./providerName";

type Limit = { used_percent?: number | null; window_minutes?: number; resets_at?: number | null } | null;
type LimitsData = { primary?: Limit; secondary?: Limit };
export type ProviderUsage =
  | { kind: "limits"; ts: number; stale_s?: number; label?: string | null; data: LimitsData }
  | {
      kind: "tokens";
      ts: number;
      data: { input: number; output: number; turns: number; cost?: number | null; period?: "today" | "7d" };
    }
  | { kind: "ledger" }
  | null;
export type Usage = {
  providers?: Record<string, ProviderUsage>;
  models: Record<string, { turns: number; output: number }>;
};

/** Une fenêtre de quota. `percent` est nul quand elle s'est remise à zéro
 *  depuis le relevé : Codex et Grok ne disent leur quota que pendant un tour,
 *  l'ancien pourcentage ne vaut plus rien passé `resetsAt`. */
export type QuotaWindow = { minutes: number; percent: number | null; resetsAt: number | null };

const FIVE_HOURS = 300;
const WEEK = 10_080;

/** Les fenêtres dont un fournisseur donne la part utilisée, la plus courte
 *  d'abord. La durée vient du fournisseur, sinon de la place dans la réponse. */
export function quotaWindows(usage: ProviderUsage | undefined, now = Date.now()): QuotaWindow[] {
  if (usage?.kind !== "limits") return [];
  const { primary, secondary } = usage.data ?? {};
  return [{ limit: primary, minutes: FIVE_HOURS }, { limit: secondary, minutes: WEEK }].flatMap(({ limit, minutes }) => {
    if (limit?.used_percent == null) return [];
    const resetsAt = limit.resets_at ? limit.resets_at * 1000 : null;
    return [{
      minutes: limit.window_minutes || minutes,
      percent: resetsAt != null && resetsAt <= now ? null : limit.used_percent,
      resetsAt,
    }];
  });
}

// Retain messages received before the optional usage panel is first mounted.
let latestUsage: Usage | null = null;
const usageListeners = new Set<() => void>();
export const readUsageSnapshot = (): Usage | null => latestUsage;
export function writeUsageSnapshot(usage: Usage): void {
  latestUsage = usage;
  usageListeners.forEach((listener) => listener());
}
/** Abonnement (useSyncExternalStore) : le pied de la colonne suit le quota. */
export function subscribeUsage(listener: () => void): () => void {
  usageListeners.add(listener);
  return () => { usageListeners.delete(listener); };
}

export function worstDetailOf(
  u: Usage | null,
): { provider: string; name: string; pct: number } | null {
  if (!u) return null;
  let best: { provider: string; name: string; pct: number } | null = null;
  for (const [id, p] of Object.entries(u.providers ?? {})) {
    for (const { percent } of quotaWindows(p)) {
      if (percent != null && (!best || percent > best.pct)) best = { provider: id, name: providerName(id), pct: percent };
    }
  }
  return best;
}

export function openCodeSummaryOf(
  u: Usage | null,
): { tokens: number; turns: number; cost: number } | null {
  const oc = u?.providers?.opencode;
  if (oc?.kind !== "tokens") return null;
  const tokens = (oc.data.input ?? 0) + (oc.data.output ?? 0);
  if (tokens <= 0 && (oc.data.turns ?? 0) <= 0) return null;
  return { tokens, turns: oc.data.turns ?? 0, cost: oc.data.cost ?? 0 };
}

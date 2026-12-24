import { expect, it } from "vitest";
import { quotaWindows, worstDetailOf, type ProviderUsage } from "./usageSummary";

const now = Date.now();
const inOneHour = now / 1000 + 3600;
const limits = (data: Extract<ProviderUsage, { kind: "limits" }>["data"]): ProviderUsage => ({ kind: "limits", ts: now, data });

it("donne à chaque fenêtre sa durée : celle du fournisseur, sinon sa place", () => {
  expect(quotaWindows(limits({ primary: { used_percent: 12 }, secondary: { used_percent: 40 } })).map((w) => w.minutes)).toEqual([300, 10_080]);
  // un abonnement n'a parfois qu'une fenêtre, d'une semaine, rangée à la première place
  expect(quotaWindows(limits({ primary: { used_percent: 12, window_minutes: 10_080 }, secondary: null }))).toHaveLength(1);
  expect(quotaWindows(limits({ primary: { used_percent: 12, window_minutes: 10_080 }, secondary: null }))[0].minutes).toBe(10_080);
  expect(quotaWindows({ kind: "ledger" })).toEqual([]);
});

it("un relevé d’avant la remise à zéro ne compte plus", () => {
  const codex = limits({
    primary: { used_percent: 96, resets_at: now / 1000 - 60 },
    secondary: { used_percent: 41, resets_at: inOneHour },
  });
  expect(quotaWindows(codex).map((w) => w.percent)).toEqual([null, 41]);
  expect(worstDetailOf({ models: {}, providers: { codex } })).toEqual({ provider: "codex", name: "Codex", pct: 41 });
});

it("retient la fenêtre la plus entamée, tous fournisseurs confondus", () => {
  expect(worstDetailOf({ models: {}, providers: {
    claude: limits({ primary: { used_percent: 12 }, secondary: { used_percent: 87 } }),
    codex: limits({ primary: { used_percent: 40 } }),
    kimi: null,
  } })).toEqual({ provider: "claude", name: "Claude", pct: 87 });
  expect(worstDetailOf({ models: {}, providers: {} })).toBeNull();
});

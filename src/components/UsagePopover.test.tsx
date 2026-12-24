import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLanguage } from "../lib/i18n";
import { writeUsageSnapshot, type Usage } from "../lib/usageSummary";
import { wsSend } from "../lib/wsBus";
import UsagePopover from "./UsagePopover";

vi.mock("../lib/wsBus", () => ({ wsSend: vi.fn() }));

const now = Date.now();
const shown = () => screen.getByRole("dialog");
/** Le texte d’une rangée, ses espaces insécables lues comme des espaces. */
const plain = (node: Element) => (node.textContent ?? "").replace(/[\u00a0\u202f]/g, " ");
const open = (usage: Usage) => {
  writeUsageSnapshot(usage);
  return render(<UsagePopover open onClose={() => {}} />);
};

afterEach(() => { cleanup(); setLanguage("en"); });

it("garde le relevé reçu avant la première ouverture et suit les suivants", () => {
  open({ models: { "cached-before-open": { turns: 1, output: 123 } } });
  expect(within(shown()).getByText("cached-before-open")).toBeTruthy();
  act(() => writeUsageSnapshot({ models: { "updated-since": { turns: 2, output: 456 } } }));
  expect(within(shown()).getByText("updated-since")).toBeTruthy();
  expect(within(shown()).queryByText("cached-before-open")).toBeNull();
  expect(wsSend).not.toHaveBeenCalled();
});

it("une rangée par fenêtre, avec sa part et sa remise à zéro", () => {
  setLanguage("fr");
  open({ models: {}, providers: {
    claude: { kind: "limits", ts: now, stale_s: 20, data: {
      primary: { used_percent: 42, resets_at: now / 1000 + 60 }, secondary: { used_percent: 87, resets_at: now / 1000 + 5 * 86_400 },
    } },
    codex: { kind: "limits", ts: now, stale_s: 7200, label: "Pro", data: { primary: { used_percent: 12, window_minutes: 10_080, resets_at: now / 1000 - 60 }, secondary: null } },
    kimi: null,
    opencode: { kind: "ledger" },
  } });
  const claude = within(shown()).getByRole("region", { name: "Claude" });
  expect(within(claude).getAllByRole("listitem").map(plain)[0]).toMatch(/^5 h42 %\d\d h \d\d$/);
  expect(within(claude).getAllByRole("listitem").map(plain)[1]).toMatch(/^Semaine87 %\S+ \d\d h \d\d$/);
  expect(within(claude).getByRole("meter", { name: "Claude · Semaine" }).getAttribute("data-tone")).toBe("error");
  expect(claude.querySelector("h3")!.textContent).toBe("Claude");
  // une seule fenêtre, d'une semaine, rangée à la première place, et un relevé qui date
  const codex = within(shown()).getByRole("region", { name: "Codex" });
  expect(plain(codex)).toBe("CodexPro · mis à jour il y a 2 hSemaineremis à zéro");
  expect(within(shown()).getByText("Quota non communiqué : Kimi, OpenCode")).toBeTruthy();
});

it("compte les tokens, les tours et le coût de ce qui n’a pas de quota", () => {
  open({
    providers: { opencode: { kind: "tokens", ts: now, data: { input: 120_000, output: 8_000, turns: 5, cost: 0.42, period: "today" } } },
    models: { "opencode-go/gpt-6-luna": { turns: 5, output: 8_000 }, "claude-opus-5-6[1m]": { turns: 1, output: 12_300 } },
  });
  expect(within(shown()).getByText("128k tokens · 5 turns · US$0.42")).toBeTruthy();
  const models = within(shown()).getByRole("region", { name: "Models, today" });
  expect(within(models).getAllByRole("listitem").map(plain)).toEqual(["Opus 5.61 turn12.3k", "GPT 6 Luna5 turns8k"]);
});

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { setLanguage } from "../../lib/i18n";
import { writeUsageSnapshot, type Usage } from "../../lib/usageSummary";
import { renderUi, resetTestState } from "../../test/render";
import { SideFoot } from "./SideFoot";

const quota = (percent: number): Usage => ({
  providers: { codex: { kind: "limits", ts: 0, data: { primary: { used_percent: percent } } } },
  models: {},
});

beforeEach(() => { resetTestState(); setLanguage("fr"); writeUsageSnapshot({ models: {} }); });
afterEach(cleanup);

it("l'anneau du quota entoure la roue, et change de couleur quand il reste peu", () => {
  renderUi(<SideFoot onSettings={() => {}} />);
  const gauge = () => document.querySelector<SVGElement>(".side-gauge");
  expect(gauge()).toBeNull();
  expect(screen.getByRole("button", { name: "Usage" })).toHaveTextContent("Usage");

  act(() => writeUsageSnapshot(quota(41)));
  expect(gauge()!.style.getPropertyValue("--spent")).toBe("41");
  expect(gauge()).not.toHaveAttribute("data-low");
  expect(screen.getByRole("button", { name: /^Usage · Codex 41/ })).toBeInTheDocument();

  act(() => writeUsageSnapshot(quota(85)));
  expect(gauge()).toHaveAttribute("data-low");
});

it("la roue ouvre les réglages, le chiffre ouvre le détail du quota", () => {
  const onSettings = vi.fn();
  const onUsage = vi.fn();
  window.addEventListener("usage-toggle", onUsage);
  renderUi(<SideFoot onSettings={onSettings} />);
  fireEvent.click(screen.getByRole("button", { name: "Réglages" }));
  expect(onSettings).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Usage" }));
  expect(onUsage).toHaveBeenCalledTimes(1);
  window.removeEventListener("usage-toggle", onUsage);
});

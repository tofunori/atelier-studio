import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../../lib/i18n";
import { CopyButton, CopyTextButton } from "./CopyButton";
import { copyText } from "./useCopy";

const said = vi.hoisted(() => ({ showError: vi.fn(), showSuccess: vi.fn() }));
vi.mock("./toast", () => said);

const writeText = vi.fn(async (_text: string) => {});
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe.each([
  ["icône", <CopyButton key="i" text="albédo" label="Copier le code" />],
  ["mot", <CopyTextButton key="m" text="albédo" label="Copier le code" />],
])("copier, bouton à %s", (_kind, button) => {
  it("dit que c'est fait, puis redevient ce qu'il était", async () => {
    render(button);
    await click("Copier le code");
    expect(writeText).toHaveBeenCalledWith("albédo");
    expect(screen.getByRole("button", { name: t("action.copy-done") })).toBeTruthy();
    // le bouton l'a dit : pas de message en plus
    expect(said.showSuccess).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1600); });
    expect(screen.getByRole("button", { name: "Copier le code" })).toBeTruthy();
  });

  it("un refus du presse-papiers se dit et ne passe pas pour une copie", async () => {
    writeText.mockRejectedValue(new Error("refusé"));
    render(button);
    await click("Copier le code");
    expect(said.showError).toHaveBeenCalledWith(t("action.copy-failed"));
    expect(screen.getByRole("button", { name: "Copier le code" })).toBeTruthy();
  });
});

it("copier depuis un menu laisse un message, puisque le menu s'est refermé", async () => {
  await copyText("Marshall2020");
  expect(writeText).toHaveBeenCalledWith("Marshall2020");
  expect(said.showSuccess).toHaveBeenCalledWith(t("action.copied"));
});

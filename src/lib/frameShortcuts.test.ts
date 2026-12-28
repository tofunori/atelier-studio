import { afterEach, expect, it, vi } from "vitest";
import { replayFrameShortcut } from "./frameShortcuts";

const heard = vi.fn();
const listen = (event: KeyboardEvent) => heard(event.code, event.shiftKey, event.altKey);

afterEach(() => { window.removeEventListener("keydown", listen); heard.mockClear(); });

it("rejoue les raccourcis de l'app tapés dans un document, et eux seuls", () => {
  window.addEventListener("keydown", listen);
  for (const code of ["KeyK", "KeyN", "Backslash"]) replayFrameShortcut({ code });
  replayFrameShortcut({ code: "KeyA", shift: true });
  for (const data of [{ code: "KeyW" }, { code: 3 }, null, "KeyK"]) replayFrameShortcut(data);
  expect(heard.mock.calls).toEqual([
    ["KeyK", false, false], ["KeyN", false, false], ["Backslash", false, false], ["KeyA", true, false],
  ]);
});

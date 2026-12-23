import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AtelierInboundMessage } from "./ipc";
import { answerWord } from "./wordHost";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const native = vi.mocked(invoke);
const WORD = "http://127.0.0.1:18790/.fig_thumbs/docx_studio.html?path=%2Fd%2Fa.docx";

/** Un cadre d'Atelier dont la fenêtre note ce qu'on lui répond. */
function frame(src: string) {
  const el = document.createElement("iframe");
  document.body.append(el);
  Object.defineProperty(el, "src", { value: src });
  const back = vi.spyOn(el.contentWindow!, "postMessage").mockImplementation(() => undefined);
  const say = (data: Record<string, unknown>, failed = vi.fn()) => {
    answerWord(new MessageEvent("message", {
      origin: "http://127.0.0.1:18790", source: el.contentWindow, data: { nonce: "n", ...data } as AtelierInboundMessage,
    }), failed);
    return failed;
  };
  return { el, back, say };
}

describe("answerWord", () => {
  beforeEach(() => { native.mockReset().mockResolvedValue(null); });
  afterEach(() => { document.body.replaceChildren(); });

  it("ne colle et n'apprend un mot que pour le panneau Word qui a le clavier", () => {
    const word = frame(WORD), other = frame("http://127.0.0.1:18790/.fig_thumbs/latex_studio.html?path=a.tex");
    const both = (from: typeof word) => { from.say({ type: "atelier-paste" }); from.say({ type: "atelier-spelling-learn", word: "névé" }); };
    both(word);
    other.el.focus();
    both(other);
    both(word);
    expect(native).not.toHaveBeenCalled();
    word.el.focus();
    both(word);
    expect(native.mock.calls).toEqual([["clipboard_paste"], ["spelling_learn", { word: "névé" }]]);
  });

  it("rend au panneau ce que le système dit d'un mot, ou rien", async () => {
    const { back, say } = frame(WORD), ask = { type: "atelier-spelling", id: 7, text: "La glasse", start: 3, end: 9 };
    const found = { start: 3, end: 9, guesses: ["glace"] };
    native.mockResolvedValueOnce(found).mockRejectedValueOnce("absente");
    say(ask);
    await vi.waitFor(() => expect(back).toHaveBeenCalledWith({ type: "atelier-spelling-done", id: 7, found }, "http://127.0.0.1:18790"));
    expect(native).toHaveBeenCalledWith("spelling_check", { text: "La glasse", start: 3, end: 9 });
    const failed = say({ ...ask, id: 8 });
    await vi.waitFor(() => expect(back).toHaveBeenLastCalledWith({ type: "atelier-spelling-done", id: 8, found: null }, "http://127.0.0.1:18790"));
    expect(failed).not.toHaveBeenCalled();
  });

  it("dit pourquoi le système n'a pas collé", async () => {
    const word = frame(WORD);
    word.el.focus();
    native.mockRejectedValueOnce("refusé");
    const failed = word.say({ type: "atelier-paste" });
    await vi.waitFor(() => expect(failed).toHaveBeenCalledWith("refusé"));
  });
});

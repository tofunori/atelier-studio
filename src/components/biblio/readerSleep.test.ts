import { afterEach, expect, it, vi } from "vitest";
import { scheduleReaderSleep } from "./readerSleep";

const original = "http://127.0.0.1:3100/.fig_thumbs/pdf_viewer.html?file=zotero/key/t.pdf#atelier_nonce=n";
function open(recent = false) {
  vi.useFakeTimers();
  const panel = document.createElement("section");
  const frame = document.createElement("iframe");
  panel.hidden = true;
  frame.src = original;
  document.body.append(panel);
  panel.append(frame);
  const send = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
  const close = vi.fn();
  const incoming: { onmessage?: (event: {data: unknown}) => void; close: typeof close } = { close };
  vi.stubGlobal("MessageChannel", class { port1 = incoming; port2 = {}; });
  const suspend = vi.fn();
  const dispose = scheduleReaderSleep(frame, original, () => recent, suspend);
  return { panel, frame, send, close, suspend, dispose, reply: (data: unknown) => incoming.onmessage?.({ data }) };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("demande au bon lecteur son accord avant de libérer le cadre", () => {
  const { send, suspend, reply, close, dispose } = open();
  vi.advanceTimersByTime(59_999);
  expect(send).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(send).toHaveBeenCalledWith({ type: "atelier-pdf-sleep", nonce: "n" }, "http://127.0.0.1:3100", [{}]);
  expect(suspend).not.toHaveBeenCalled();
  const bookmark = '{"page":5,"y":0.36,"zoom":"width","left":0}';
  reply(bookmark);
  expect(suspend).toHaveBeenCalledWith(original + "&atelier_pdf_place=" + encodeURIComponent(bookmark));
  expect(close).toHaveBeenCalledOnce();
  dispose();
});

it("laisse disponibles plus longtemps les derniers articles et ne force jamais un refus", () => {
  const { send, suspend, close, dispose, reply } = open(true);
  vi.advanceTimersByTime(299_999);
  expect(send).not.toHaveBeenCalled();
  vi.advanceTimersByTime(5_001);
  expect(send).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalled();
  reply('{"page":4}');
  expect(suspend).not.toHaveBeenCalled();
  dispose();
});

it.each(["changement de page", "retour", "démontage", "annulation"])("ignore une réponse après %s", (action) => {
  const { panel, frame, dispose, suspend, reply } = open();
  vi.advanceTimersByTime(60_000);
  if (action === "changement de page") frame.src = original.replace("t.pdf", "u.pdf");
  if (action === "retour") panel.hidden = false;
  if (action === "démontage") frame.remove();
  if (action === "annulation") dispose();
  reply('{"page":5}');
  expect(suspend).not.toHaveBeenCalled();
  dispose();
});

it("conserve le document quand WebKit refuse le transfert du port", () => {
  const { send, suspend, close, dispose } = open();
  send.mockImplementationOnce(() => { throw new Error("transfer"); });
  vi.advanceTimersByTime(60_000);
  expect(close).toHaveBeenCalledOnce();
  expect(suspend).not.toHaveBeenCalled();
  dispose();
});

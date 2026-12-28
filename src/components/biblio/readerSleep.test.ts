import { afterEach, expect, it, vi } from "vitest";
import { scheduleReaderSleep } from "./readerSleep";

const original = "http://127.0.0.1:3100/.fig_thumbs/pdf_viewer.html?file=zotero/key/t.pdf#atelier_nonce=n";
function open(recent = false, ready?: (ask: () => void) => void) {
  vi.useFakeTimers();
  const panel = document.createElement("section");
  const frame = document.createElement("iframe");
  panel.hidden = true;
  frame.src = original;
  document.body.append(panel);
  panel.append(frame);
  const send = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
  const close = vi.fn();
  const channels: { onmessage?: (event: {data: unknown}) => void; close: typeof close }[] = [];
  vi.stubGlobal("MessageChannel", class {
    port1 = { close };
    port2 = {};
    constructor() { channels.push(this.port1); }
  });
  const suspend = vi.fn();
  const dispose = scheduleReaderSleep(frame, original, () => recent, suspend, ready);
  return { panel, frame, send, close, suspend, dispose, channels,
    reply: (data: unknown) => channels[channels.length - 1]?.onmessage?.({ data }) };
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

it("un accord tardif après un chargement lent ne vaut que pour la demande ordinaire", () => {
  let pressure!: () => void;
  const { send, suspend, channels, close, dispose, reply } = open(false, ask => { pressure = ask; });
  vi.advanceTimersByTime(6000);
  pressure();
  expect(send).toHaveBeenCalledOnce();
  const late = channels[0].onmessage!;
  vi.advanceTimersByTime(5000);
  expect(close).toHaveBeenCalledOnce();
  pressure();
  vi.advanceTimersByTime(48_999);
  expect(send).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1);
  expect(send).toHaveBeenCalledTimes(2);
  late({ data: '{"page":4}' });
  expect(suspend).not.toHaveBeenCalled();
  reply('{"page":7}');
  expect(suspend).toHaveBeenCalledWith(original + "&atelier_pdf_place=" + encodeURIComponent('{"page":7}'));
  dispose();
  expect(close).toHaveBeenCalledTimes(2);
});

it("une demande avancée à la dernière seconde ne double pas les ports et ne relance jamais en boucle", () => {
  let pressure!: () => void;
  const { send, suspend, close, dispose } = open(false, ask => { pressure = ask; });
  vi.advanceTimersByTime(59_000);
  pressure();
  vi.advanceTimersByTime(1000);
  expect(send).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(300_000);
  pressure();
  expect(send).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledTimes(2);
  expect(suspend).not.toHaveBeenCalled();
  dispose();
});

it("le retrait du cadre entre les deux demandes arrête la veille", () => {
  const { send, suspend, close, dispose } = open(false, ask => ask());
  vi.advanceTimersByTime(12_000);
  dispose();
  vi.advanceTimersByTime(300_000);
  expect(send).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(suspend).not.toHaveBeenCalled();
});

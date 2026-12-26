import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { reference } from "../../test/library";
import { BiblioReaders } from "./BiblioReaders";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("rend la mémoire des 8 lecteurs au repos et rouvre le bon document à la bonne page", () => {
  vi.useFakeTimers();
  const tabs = Array.from({length: 8}, (_, i) => ({
    key: String(i),
    item: reference(i, {pdf: {key: "PDF" + i, file: i + ".pdf"}}),
    target: null,
  }));
  const place = JSON.stringify({page: 6, y: 0.125, zoom: "width", left: 0});
  vi.stubGlobal("MessageChannel", class {
    port1 = {onmessage: null as null | ((m: {data: string}) => void), close: vi.fn()};
    port2 = {reply: () => this.port1.onmessage?.({data: place})};
  });
  const readers = (active: string | null) =>
    <BiblioReaders tabs={tabs} active={active} galleryUrl="http://gallery/#atelier_nonce=n" />;
  const {container, rerender} = render(readers("0"));
  const frames = () => [...container.querySelectorAll("iframe")];
  expect(frames()).toHaveLength(8);
  for (const frame of frames()) {
    const send = vi.fn((message, origin, ports?: {reply: () => void}[]) => {
      if (message.type !== "atelier-pdf-sleep") return;
      expect(origin).toBe("http://gallery");
      expect(message.nonce).toBe("n");
      ports![0].reply();
    });
    vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(send);
    fireEvent.load(frame);
  }
  for (const tab of tabs) rerender(readers(tab.key));
  rerender(readers(null));
  act(() => vi.advanceTimersByTime(5_999));
  expect(frames()).toHaveLength(8);
  act(() => vi.advanceTimersByTime(1));
  expect(frames().map(f => f.parentElement!.id)).toEqual(["biblio-panel-4", "biblio-panel-5", "biblio-panel-6", "biblio-panel-7"]);
  act(() => vi.advanceTimersByTime(54_000));
  expect(frames().map(f => f.parentElement!.id)).toEqual(["biblio-panel-6", "biblio-panel-7"]);
  act(() => vi.advanceTimersByTime(240_000));
  expect(frames()).toHaveLength(0);
  expect(container.querySelectorAll('[role="tabpanel"]')).toHaveLength(8);
  rerender(readers("3"));
  expect(frames()).toHaveLength(1);
  const next = new URL(frames()[0].src);
  expect(next.searchParams.get("file")).toBe("zotero/PDF3/3.pdf");
  expect(new URLSearchParams(next.hash.slice(1)).get("atelier_pdf_place")).toBe(place);
});

it("à l'ouverture du cinquième PDF, propose le repos au plus ancien, même après six secondes d'inactivité", () => {
  vi.useFakeTimers();
  const tabs = Array.from({length: 6}, (_, i) => ({
    key: String(i), item: reference(i, {pdf: {key: "PDF" + i, file: i + ".pdf"}}), target: null,
  }));
  const channels: { onmessage?: (m: {data: string}) => void; close: ReturnType<typeof vi.fn> }[] = [];
  vi.stubGlobal("MessageChannel", class {
    port1 = { close: vi.fn() };
    port2 = {};
    constructor() { channels.push(this.port1); }
  });
  const group = (count: number, active: string) =>
    <BiblioReaders tabs={tabs.slice(0, count)} active={active} galleryUrl="http://gallery/#atelier_nonce=n" />;
  const {container, rerender} = render(group(1, "0"));
  const requests: number[] = [];
  const watch = (i: number) => {
    const frame = container.querySelector<HTMLIFrameElement>(`#biblio-panel-${i} iframe`)!;
    vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(message => {
      if (message.type === "atelier-pdf-sleep") requests.push(i);
    });
    fireEvent.load(frame);
  };
  watch(0);
  for (let i = 1; i < 4; i++) {
    rerender(group(i + 1, String(i)));
    watch(i);
  }
  // La comparaison ramène le premier article en tête.
  rerender(group(4, "0"));
  act(() => vi.advanceTimersByTime(9_000));
  expect(requests).toEqual([]);
  rerender(group(5, "4"));
  watch(4);
  expect(requests).toEqual([1]);
  // Un lecteur avec une annotation en cours peut ne jamais répondre.
  act(() => vi.advanceTimersByTime(5_001));
  expect(channels[0].close).toHaveBeenCalledOnce();
  rerender(group(6, "5"));
  watch(5);
  expect(requests).toEqual([1, 2]);
  // Une réactivation annule aussi un accord en transit.
  rerender(group(6, "2"));
  act(() => { channels[1].onmessage?.({ data: '{"page":2}' }); });
  expect(container.querySelectorAll("iframe")).toHaveLength(6);
  expect(requests.filter(i => i === 1 || i === 2)).toEqual([1, 2]);
  expect(requests).not.toContain(5);
});

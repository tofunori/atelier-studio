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
  act(() => vi.advanceTimersByTime(60_000));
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

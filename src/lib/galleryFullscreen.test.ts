// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { galleryViewport, installGalleryFullscreen, showGalleryGrid } from "./galleryFullscreen";

describe("gallery fullscreen bridge", () => {
  let cleanup: () => void;
  const onChange = vi.fn();
  const nonce = "gallery-test";
  function frame(port = 18790) {
    const el = document.createElement("iframe");
    el.src = `http://127.0.0.1:${port}/?embedded=atelier`;
    el.dataset.atelierRole = "gallery";
    el.className = "atelier";
    el.showPopover = vi.fn(); el.hidePopover = vi.fn();
    document.body.append(el);
    return el;
  }
  function send(el: HTMLIFrameElement, active = true, overrides = {}) {
    window.dispatchEvent(new MessageEvent("message", { source: el.contentWindow, origin: new URL(el.src).origin,
      data: { type: "atelier-gallery-fullscreen", nonce, active }, ...overrides }));
  }
  beforeEach(() => { onChange.mockClear(); cleanup = installGalleryFullscreen(nonce, onChange); });
  afterEach(() => { cleanup(); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  it("promotes the exact secondary frame without replacing it, then restores it", () => {
    const first = frame(), second = frame(18791), context = second.contentWindow;
    send(second);
    expect(second.showPopover).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(first.showPopover).not.toHaveBeenCalled();
    expect(second.contentWindow).toBe(context);
    send(second, false);
    expect(second.hidePopover).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenLastCalledWith(false);
    expect(second.hasAttribute("popover")).toBe(false);
    expect(second.className).toBe("atelier");
  });
  it("rejects a wrong nonce, mismatched source origin and non-gallery window", () => {
    const el = frame();
    send(el, true, { data: { type: "atelier-gallery-fullscreen", nonce: "wrong", active: true } });
    send(el, true, { origin: "http://127.0.0.1:18791" });
    send(el, true, { source: window });
    expect(el.showPopover).not.toHaveBeenCalled();
  });
  it("rejects malformed flags and hidden galleries", () => {
    const el = frame();
    send(el, true, { data: { type: "atelier-gallery-fullscreen", nonce, active: "true" } });
    el.hidden = true; send(el);
    expect(el.showPopover).not.toHaveBeenCalled();
  });
  it("switches galleries and leaves on Escape", () => {
    const first = frame(), second = frame(18791);
    send(first); send(second);
    expect(first.hidePopover).toHaveBeenCalledOnce();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(second.hidePopover).toHaveBeenCalledOnce();
  });
  it("cleans up when a frame reloads or its containing tab hides", async () => {
    const el = frame();
    send(el); el.dispatchEvent(new Event("load"));
    expect(el.hasAttribute("popover")).toBe(false);
    send(el); el.style.display = "none";
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(el.hasAttribute("popover")).toBe(false);
  });
  it("opening a normal viewer never promotes the iframe", () => {
    const el = frame();
    send(el, true, { data: { type: "atelier-gallery-viewport-request", nonce, active: true } });
    expect(el.showPopover).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(el.hasAttribute("popover")).toBe(false);
  });
  function viewport(el: HTMLIFrameElement, active = true) {
    send(el, active, { data: { type: "atelier-gallery-viewport-request", nonce, active } });
  }
  it("un défilement du chat ne mesure ni ne réveille la galerie voisine", () => {
    const chat = document.createElement("div"), el = frame();
    document.body.append(chat);
    const box = vi.spyOn(el, "getBoundingClientRect");
    const post = vi.spyOn(el.contentWindow!, "postMessage");
    viewport(el);
    expect(post).toHaveBeenCalledOnce();
    box.mockClear();
    for (let i = 0; i < 60; i++) chat.dispatchEvent(new Event("scroll"));
    expect(box).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("resize"));
    expect(box).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledOnce();
    viewport(el); // Une nouvelle demande reçoit toujours sa première mesure.
    expect(post).toHaveBeenCalledTimes(2);
  });
  it("informe le seul volet concerné quand son cadrage change", () => {
    const pane = document.createElement("section");
    pane.style.overflowY = "auto";
    const a = frame(), b = frame(18791);
    document.body.append(pane); pane.append(a);
    let top = -20;
    a.getBoundingClientRect = () => ({ top, left: 0, bottom: top + 600, right: 640 } as DOMRect);
    pane.getBoundingClientRect = () => ({ top: 0, left: 0, bottom: 400, right: 640 } as DOMRect);
    const sendA = vi.spyOn(a.contentWindow!, "postMessage"), sendB = vi.spyOn(b.contentWindow!, "postMessage");
    viewport(a); viewport(b);
    top = -65;
    pane.dispatchEvent(new Event("scroll"));
    expect(sendA).toHaveBeenLastCalledWith({ type: "atelier-gallery-viewport", nonce, x: 0, y: 65, width: 640, height: 400 }, new URL(a.src).origin);
    expect(sendA).toHaveBeenCalledTimes(2);
    expect(sendB).toHaveBeenCalledOnce();
    viewport(a, false);
    top = -88;
    pane.dispatchEvent(new Event("scroll"));
    expect(sendA).toHaveBeenCalledTimes(2);
  });
  it("libère les volets retirés sans attendre un autre défilement et garde les ancêtres partagés", async () => {
    cleanup();
    const watched = new Set<Element>();
    vi.stubGlobal("ResizeObserver", class {
      observe(el: Element) { watched.add(el); }
      unobserve(el: Element) { watched.delete(el); }
      disconnect() { watched.clear(); }
    });
    cleanup = installGalleryFullscreen(nonce);
    const pane = document.createElement("section");
    document.body.append(pane);
    const a = frame(), b = frame(18791);
    pane.append(a);
    viewport(a); viewport(b);
    expect(watched.has(a) && watched.has(pane) && watched.has(b)).toBe(true);
    pane.remove();
    await Promise.resolve();
    expect(watched.has(a)).toBe(false);
    expect(watched.has(pane)).toBe(false);
    expect(watched.has(b) && watched.has(document.body)).toBe(true);
    viewport(b, false);
    expect(watched.size).toBe(0);
  });
  it("le plein écran ne recalcule pas sa visibilité à chaque mot du chat", async () => {
    const chat = document.createElement("div"), el = frame();
    document.body.append(chat);
    send(el);
    await Promise.resolve();
    const computed = vi.spyOn(window, "getComputedStyle");
    chat.append(document.createElement("span"));
    chat.className = "en-cours";
    await Promise.resolve();
    expect(computed.mock.calls.some(([node]) => node === el)).toBe(false);
    el.hidden = true;
    await Promise.resolve();
    expect(el.hasAttribute("popover")).toBe(false);
  });
  it("fits the normal viewer to the visible portion of a scrolled pane", () => {
    const el = frame(), pane = document.createElement("section");
    pane.style.overflowX = "hidden"; pane.style.overflowY = "auto";
    document.body.append(pane); pane.append(el);
    el.getBoundingClientRect = () => ({ left: 500, top: -100, right: 900, bottom: 700 } as DOMRect);
    pane.getBoundingClientRect = () => ({ left: 500, top: 50, right: 900, bottom: 600 } as DOMRect);
    expect(galleryViewport(el)).toEqual({ x: 0, y: 150, width: 400, height: 550 });
  });
  it("restores the frame if entering the top layer fails", () => {
    const el = frame(); el.showPopover = vi.fn(() => { throw new Error("unavailable"); });
    send(el);
    expect(el.hasAttribute("popover")).toBe(false);
    expect(el.className).toBe("atelier");
  });
});

describe("showGalleryGrid", () => {
  afterEach(() => { document.body.replaceChildren(); });
  it("asks every gallery frame, at its own origin, to return to the grid", () => {
    const frames = [18790, 18791].map((port) => {
      const el = document.createElement("iframe");
      el.src = `http://127.0.0.1:${port}/?embedded=atelier`;
      el.dataset.atelierRole = "gallery";
      document.body.append(el);
      return el;
    });
    const other = document.createElement("iframe");
    other.src = "http://127.0.0.1:18792/.fig_thumbs/pdf_viewer.html";
    document.body.append(other);
    const posts = [...frames, other].map((el) => vi.spyOn(el.contentWindow!, "postMessage").mockImplementation(() => {}));
    showGalleryGrid();
    expect(posts[0]).toHaveBeenCalledWith({ type: "atelier-gallery-grid" }, "http://127.0.0.1:18790");
    expect(posts[1]).toHaveBeenCalledWith({ type: "atelier-gallery-grid" }, "http://127.0.0.1:18791");
    expect(posts[2]).not.toHaveBeenCalled();
  });
});

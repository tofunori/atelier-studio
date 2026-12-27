import { isTrustedAtelierMessage } from "./ipc";

/** Visible portion of a gallery frame, including clipping by grouped scroll panes. */
export function galleryViewport(frame: HTMLIFrameElement) {
  const rect = frame.getBoundingClientRect();
  let left = Math.max(0, rect.left), top = Math.max(0, rect.top);
  let right = Math.min(window.innerWidth, rect.right), bottom = Math.min(window.innerHeight, rect.bottom);
  for (let node = frame.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node), box = node.getBoundingClientRect();
    if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) { left = Math.max(left, box.left); right = Math.min(right, box.right); }
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom); }
  }
  return { x: Math.max(0, left - rect.left), y: Math.max(0, top - rect.top), width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

/** Promote the existing iframe to the top layer: no reload, no pane clipping. */
export function installGalleryFullscreen(nonce: string, onChange: (active: boolean) => void = () => {}) {
  let active: HTMLIFrameElement | null = null;
  let origin = "";
  const viewers = new Map<HTMLIFrameElement, { origin: string; last?: ReturnType<typeof galleryViewport> }>();
  const updateViewports = (event?: Event) => {
    const scroller = event?.type === "scroll" && event.target instanceof Element ? event.target : null;
    for (const [frame, viewer] of viewers) {
      // The chat scrolls on every animation frame. Only a scroll ancestor
      // of this viewer (or the document) can move its viewport.
      if (!frame.isConnected || (scroller && !scroller.contains(frame))) continue;
      const box = galleryViewport(frame);
      const { last } = viewer;
      if (last && last.x === box.x && last.y === box.y && last.width === box.width && last.height === box.height) continue;
      viewer.last = box;
      frame.contentWindow?.postMessage({ type: "atelier-gallery-viewport", nonce, ...box }, viewer.origin);
    }
  };
  const viewportObserver = new ResizeObserver(() => updateViewports());
  const reply = (frame: HTMLIFrameElement, targetOrigin: string, value: boolean) => {
    frame.contentWindow?.postMessage({ type: "atelier-gallery-fullscreen-state", nonce, active: value }, targetOrigin);
  };
  const leave = () => {
    const frame = active;
    if (!frame) return;
    active = null;
    onChange(false);
    frame.removeEventListener("load", leave);
    try { frame.hidePopover(); } catch { /* A detached frame has already left the top layer. */ }
    frame.removeAttribute("popover");
    frame.classList.remove("atelier-gallery-fullscreen");
    reply(frame, origin, false);
    observeFrames();
    updateViewports();
  };
  const visible = (frame: HTMLElement) => {
    for (let node: HTMLElement | null = frame; node; node = node.parentElement) {
      if (node.hidden || getComputedStyle(node).display === "none") return false;
    }
    return frame.isConnected;
  };
  const observer = new MutationObserver(records => {
    if (active && !visible(active)) { leave(); return; }
    if (records.some(record => record.type === "childList")) {
      observeFrames();
      updateViewports();
    }
  });
  // A pane may disappear without sending a final message. Watch only its
  // ancestor chain. Rebuild the shared set on removal or reparenting so
  // closing one viewer also releases its pane, even with another still open.
  function observeFrames() {
    observer.disconnect();
    viewportObserver.disconnect();
    for (const frame of viewers.keys()) {
      if (!frame.isConnected) { viewers.delete(frame); continue; }
      viewportObserver.observe(frame);
      for (let node = frame.parentElement; node; node = node.parentElement) {
        observer.observe(node, { childList: true });
        viewportObserver.observe(node);
      }
    }
    for (let node: HTMLElement | null = active; node; node = node.parentElement) {
      observer.observe(node, { childList: true, attributes: true, attributeFilter: ["style", "class", "hidden"] });
    }
    if (viewers.size) {
      window.addEventListener("resize", updateViewports);
      window.addEventListener("scroll", updateViewports, true);
    } else {
      window.removeEventListener("resize", updateViewports);
      window.removeEventListener("scroll", updateViewports, true);
    }
  }
  const receive = (event: MessageEvent) => {
    if (!isTrustedAtelierMessage(event, nonce) || !["atelier-gallery-fullscreen", "atelier-gallery-viewport-request"].includes(event.data.type)) return;
    const frame = [...document.querySelectorAll<HTMLIFrameElement>('iframe[data-atelier-role="gallery"]')]
      .find(candidate => candidate.contentWindow === event.source && new URL(candidate.src, location.href).origin === event.origin);
    if (!frame) return;
    if (event.data.type === "atelier-gallery-viewport-request") {
      if (event.data.active) viewers.set(frame, { origin: event.origin });
      else viewers.delete(frame);
      observeFrames();
      updateViewports();
      return;
    }
    if (event.data.type !== "atelier-gallery-fullscreen") return;
    if (!event.data.active) {
      if (active === frame) leave();
      return;
    }
    if (active === frame) return;
    if (!visible(frame) || typeof frame.showPopover !== "function") {
      reply(frame, event.origin, false);
      return;
    }
    leave();
    active = frame;
    origin = event.origin;
    frame.setAttribute("popover", "manual");
    frame.classList.add("atelier-gallery-fullscreen");
    try {
      frame.showPopover();
      onChange(true);
      frame.focus({ preventScroll: true });
      frame.addEventListener("load", leave);
      observeFrames();
      reply(frame, origin, true);
    } catch { leave(); }
  };
  const keydown = (event: KeyboardEvent) => {
    if (active && event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); leave(); }
  };
  window.addEventListener("message", receive);
  window.addEventListener("keydown", keydown, true);
  return () => {
    viewers.clear();
    leave();
    observeFrames();
    window.removeEventListener("message", receive);
    window.removeEventListener("keydown", keydown, true);
  };
}

/** Top-bar Gallery icon: every gallery frame closes its viewer and shows the grid. */
export function showGalleryGrid() {
  for (const frame of document.querySelectorAll<HTMLIFrameElement>('iframe[data-atelier-role="gallery"]'))
    frame.contentWindow?.postMessage({ type: "atelier-gallery-grid" }, new URL(frame.src, location.href).origin);
}

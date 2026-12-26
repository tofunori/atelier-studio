import { useEffect, type RefObject } from "react";
import type { Mark } from "../../lib/annotations";
import { createTextRangeFinder } from "../../lib/markRanges";

const colors = new Set(["amber", "green", "blue", "red"]);

/** Les rangées virtualisées peuvent changer sans nouvel événement de chat.
 * Sans annotation, aucun observateur, ni peinture à chaque mot du flux. */
export function useChatHighlights(hostRef: RefObject<HTMLElement | null>, marks: readonly Mark[], revision: unknown) {
  useEffect(() => {
    const host = hostRef.current;
    const registry = globalThis.CSS?.highlights;
    if (!marks.length || !host || !registry || typeof Highlight !== "function") return;
    const painted = new Map<string, Highlight>();
    const clear = () => {
      for (const [name, layer] of painted) if (registry.get(name) === layer) registry.delete(name);
      painted.clear();
    };
    let frame = 0;
    const refresh = () => {
      frame = 0;
      clear();
      const find = createTextRangeFinder(host);
      for (const {text, color} of marks) {
        const ranges = find(text);
        if (!ranges.length) continue;
        const name = color && colors.has(color) ? `chat-highlight-${color}` : "chat-an";
        const layer = painted.get(name) ?? new Highlight();
        painted.set(name, layer);
        for (const range of ranges) layer.add(range);
      }
      for (const [name, layer] of painted) registry.set(name, layer);
    };
    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(refresh);
    });
    observer.observe(host, {childList: true, subtree: true, characterData: true});
    refresh();
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      clear();
    };
  }, [hostRef, marks, revision]);
}

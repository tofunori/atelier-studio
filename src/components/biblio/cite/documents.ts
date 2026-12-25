// Les documents ouverts en onglets : lesquels reçoivent une citation, et
// comment leur parler. AtelierPane date chaque onglet qu'il montre (`data-seen`)
// et le dit (`atelier-documents`).
import { useMemo, useSyncExternalStore } from "react";
import { showError } from "../../ui";
import { unsavedDocuments } from "../../../lib/unsavedDocuments";
import type { CiteTarget } from "./index";
import { strings } from "./strings";

type Done = { refused?: string; name?: string };

/** Le temps qu'une page réponde ; Zotero et le .bib se lisent en bien moins. */
const PATIENCE_MS = 10_000;
/** Un onglet qu'on vient d'ouvrir charge encore : on redemande. */
const AGAIN_MS = 250;

const frames = () => [...document.querySelectorAll<HTMLIFrameElement>("iframe.atelier[data-atelier-tab]")];
const frameOf = (tabId: string) => frames().find((frame) => frame.dataset.atelierTab === tabId);

function targetOf(frame: HTMLIFrameElement, origin: string): CiteTarget | null {
  let url: URL;
  try { url = new URL(frame.src); } catch { return null; }
  const kind = /\/(latex|docx)_studio\.html$/.exec(url.pathname)?.[1] === "docx" ? "docx" : "tex";
  const path = url.searchParams.get("path") ?? "";
  if (url.origin !== origin || !path.toLowerCase().endsWith(`.${kind}`)) return null;
  return { id: frame.dataset.atelierTab!, kind, path, name: path.split("/").pop()! };
}

/** Le dernier .tex regardé, puis le dernier .docx. */
export function targets(galleryUrl: string): CiteTarget[] {
  const origin = URL.canParse(galleryUrl) ? new URL(galleryUrl).origin : "";
  const open = frames()
    .sort((a, b) => Number(b.dataset.seen ?? 0) - Number(a.dataset.seen ?? 0))
    .map((frame) => targetOf(frame, origin));
  return (["tex", "docx"] as const).flatMap((kind) => open.find((target) => target?.kind === kind) ?? []);
}

const subscribe = (changed: () => void) => {
  window.addEventListener("atelier-documents", changed);
  return () => window.removeEventListener("atelier-documents", changed);
};

export function useCiteTargets(galleryUrl: string): CiteTarget[] {
  const known = useSyncExternalStore(subscribe, () => JSON.stringify(targets(galleryUrl)));
  return useMemo(() => JSON.parse(known) as CiteTarget[], [known]);
}

let asked = 0;

/** Un message à la page d'un onglet, et sa réponse. */
function send(frame: () => HTMLIFrameElement | undefined, message: object, again = false): Promise<Done> {
  const id = `cite-${++asked}`;
  return new Promise((resolve) => {
    const post = () => frame()?.contentWindow?.postMessage({ ...message, id }, "*");
    const finish = (done: Done) => {
      window.removeEventListener("message", onMessage);
      window.clearTimeout(late);
      window.clearInterval(repeat);
      resolve(done);
    };
    const onMessage = ({ source, data }: MessageEvent) => {
      if (source === frame()?.contentWindow && data?.type === "atelier-cite-done" && data.id === id) finish(data);
    };
    window.addEventListener("message", onMessage);
    const late = window.setTimeout(() => finish({ refused: "error" }), PATIENCE_MS);
    const repeat = again ? window.setInterval(post, AGAIN_MS) : undefined;
    post();
  });
}

/** Met l'onglet devant, puis lui donne le clavier : caché, il ne le prendrait pas. */
function bringForward(tabId: string, tries = 60) {
  window.dispatchEvent(new CustomEvent("workspace-select-tab", { detail: { id: `document:${tabId}` } }));
  const focus = (left: number) => {
    const frame = frameOf(tabId);
    if (frame?.clientHeight) frame.focus();
    else if (left) requestAnimationFrame(() => focus(left - 1));
  };
  focus(tries);
}

/** Cite au curseur de ce document. Un refus le laisse intact, et la
 *  Bibliothèque devant. */
export async function citeInto(target: CiteTarget, items: string[]): Promise<void> {
  const dirty = unsavedDocuments().map(({ path }) => path);
  const { refused, name } = await send(() => frameOf(target.id), { type: "atelier-cite", items, dirty });
  if (!refused) return bringForward(target.id);
  const { refusals } = strings();
  void showError((refusals[refused] ?? refusals.error)(name || target.name, target.name));
}

export type CitingDocument = { path: string; name: string; kind: "tex" | "docx"; count: number; line?: number; citation?: string };

/** Ouvre le document à sa première citation de l'article. */
export function openCitation({ path, line, citation }: CitingDocument) {
  window.dispatchEvent(new CustomEvent("chat-open-file", { detail: { rel: path, line: line ? String(line) : null } }));
  const shows = ({ src }: HTMLIFrameElement) => {
    const shown = URL.canParse(src) && new URL(src).searchParams.get("path");
    return !!shown && (path === shown || path.endsWith(`/${shown}`));
  };
  const frame = () => frames().find(shows);
  if (citation) void send(frame, { type: "atelier-cite-show", citation }, true);
}

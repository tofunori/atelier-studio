// Une bibliothèque Zotero pour les essais, et la connexion qui la sert.
import type { LibraryItem } from "../components/biblio/types";

export const reference = (id: number, more: Partial<LibraryItem> = {}): LibraryItem => ({
  id, key: `KEY${id}`, library: 1, type: "journalArticle", title: `Article ${id}`, authors: ["Durand"],
  added: `2020-01-${String(28 - (id % 28)).padStart(2, "0")} 00:00:00`, modified: "", ...more,
});

export const LIBRARIES = [{ id: 1, kind: "user" as const, name: "Ma bibliothèque" }, { id: 2, kind: "group" as const, name: "Labo", group: 77 }];

type Message = { type: string; requestId: number } & Record<string, any>;

export function librarySocket() {
  const sent: Message[] = [];
  const ws = Object.assign(new EventTarget(), {
    readyState: WebSocket.OPEN as number,
    send: (raw: string) => void sent.push(JSON.parse(raw)),
  }) as unknown as WebSocket;
  const all = (type: string) => sent.filter((message) => message.type === type);
  const last = (type: string) => all(type).pop()!;
  /** Répond à la dernière question de ce type, ou à celle qu'on désigne. */
  const reply = (type: string, answer: object, to = last(type)) =>
    void window.dispatchEvent(new CustomEvent("zotero-reply", { detail: { type, requestId: to.requestId, ...answer } }));
  const serve = (items: LibraryItem[], more: object = {}) =>
    reply("zoteroLibrary", { revision: `r${sent.length}`, items, collections: [], libraries: LIBRARIES, ...more });
  return { ws, all, last, reply, serve };
}

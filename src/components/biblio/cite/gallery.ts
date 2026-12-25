// Le serveur du projet, qui lit Zotero, les .tex, les .bib et les .docx.
import { libraryState } from "../store";
import type { LibraryItem } from "../types";

/** `KEY`, ou `<groupe>/KEY` : un groupe peut porter la même clé que ma bibliothèque. */
export function refOf(item: LibraryItem): string {
  const group = libraryState().libraries.find(({ id }) => id === item.library)?.group;
  return group ? `${group}/${item.key}` : item.key;
}

export async function ask<T>(galleryUrl: string, path: string, body?: object): Promise<T> {
  const url = new URL(galleryUrl);
  const token = new URLSearchParams(url.hash.slice(1)).get("atelier_token");
  const response = await fetch(url.origin + path, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { "Content-Type": "application/json" }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  const answer = await response.json();
  if (!response.ok || answer?.error) throw new Error(answer?.error ?? response.statusText);
  return answer as T;
}

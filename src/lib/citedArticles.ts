// Les articles que nomment les réponses du chat, retrouvés par le serveur dans
// la bibliothèque Zotero. Une référence est une clé, ou ce que dit la phrase :
// « Solberg et Nakamura (2022) ». Celles d'un même rendu partent ensemble.
import { useEffect, useSyncExternalStore } from "react";
import { wsSend } from "./wsBus";

export type CitedArticle = { key: string; title: string; authors: string[]; year?: string; source?: string };

const GROUP_MS = 30;
/** `null` : la bibliothèque ne l'a pas, ou plusieurs articles répondent. */
const answers = new Map<string, CitedArticle | null>();
const shown = new Map<string, number>();
const listeners = new Set<() => void>();
const wanted = new Set<string>();
let timer: number | undefined;

function send() {
  timer = undefined;
  if (wanted.size && wsSend({ type: "zoteroCites", refs: [...wanted] })) wanted.clear();
}

function ask(refs: Iterable<string>) {
  for (const ref of refs) wanted.add(ref);
  if (wanted.size) timer ??= window.setTimeout(send, GROUP_MS);
}

/** À la connexion : ce que la coupure a laissé sans réponse. */
export function resumeCitedArticles(): void {
  ask([...shown.keys()].filter((ref) => !answers.has(ref)));
}

window.addEventListener("zotero-cites", (event) => {
  const { cites } = (event as CustomEvent<{ cites: Record<string, CitedArticle | null> }>).detail;
  for (const [ref, article] of Object.entries(cites)) answers.set(ref, article);
  for (const listener of [...listeners]) listener();
});

// Un article ajouté devient un lien, un article retiré redevient du texte.
window.addEventListener("zotero-changed", () => {
  for (const ref of answers.keys()) if (!shown.has(ref)) answers.delete(ref);
  ask(shown.keys());
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** L'article que désigne `ref`, une fois la réponse arrivée ; vide : aucun. */
export function useCitedArticle(ref: string): CitedArticle | null {
  useEffect(() => {
    if (!ref) return;
    shown.set(ref, (shown.get(ref) ?? 0) + 1);
    if (!answers.has(ref)) ask([ref]);
    return () => {
      const left = shown.get(ref)! - 1;
      if (left) shown.set(ref, left);
      else shown.delete(ref);
    };
  }, [ref]);
  return useSyncExternalStore(subscribe, () => answers.get(ref) ?? null);
}

// Citer une référence : dans le .tex ou le .docx ouvert, dans le chat, ou par
// une copie. La surface place ces gestes (menu « Citer », menu d'une rangée,
// pied d'une sélection) ; ce module les fait.
import { useEffect, useMemo, useState } from "react";
import { showError, showSuccess } from "../../ui";
import type { LibraryItem } from "../types";
import { citeInChat } from "./chat";
import { citeInto, useCiteTargets } from "./documents";
import { ask, refOf } from "./gallery";
import { strings } from "./strings";

/** Un document ouvert où l'on peut citer : le dernier .tex et le dernier
 *  .docx regardés. */
export type CiteTarget = { id: string; kind: "tex" | "docx"; path: string; name: string };

/** Un geste du menu « Citer ». `hint` : ce que la copie donnera, atténué à
 *  droite. `group` change là où le menu met un séparateur. */
export type CiteAction = { id: string; group: "document" | "chat" | "copy"; label: string; hint?: string; run: () => void };

type Copies = { reference: string; key: string; bibtex: string }[];
const BETWEEN = { reference: "\n", key: ",", bibtex: "\n\n" };

/** Le presse-papiers de WebKit n'attend pas une réponse, mais accepte sa promesse. */
async function toClipboard(text: Promise<string>): Promise<void> {
  if (typeof ClipboardItem === "undefined") return navigator.clipboard.writeText(await text);
  const blob = text.then((plain) => new Blob([plain], { type: "text/plain" }));
  return navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
}

/** Les gestes pour ces références, dans l'ordre du menu. Vide si `items` l'est. */
export function useCiteActions(items: readonly LibraryItem[], galleryUrl: string): CiteAction[] {
  const targets = useCiteTargets(galleryUrl);
  const tex = targets.find(({ kind }) => kind === "tex")?.path;
  const refs = items.map(refOf).join("\n");
  const [keyed, setKeyed] = useState<{ refs: string; key: string } | null>(null);
  const copies = useMemo(() => () =>
    ask<Copies>(galleryUrl, "/cite/copy", { path: tex, items: refs.split("\n"), lang: strings().lang }), [galleryUrl, refs, tex]);

  useEffect(() => {
    if (items.length !== 1) return;
    let current = true;
    copies().then(([{ key }]) => { if (current) setKeyed({ refs, key }); }, () => {});
    return () => { current = false; };
  }, [copies, refs, items.length]);

  if (!items.length) return [];
  const s = strings();
  const copy = async (what: keyof typeof BETWEEN) => {
    try {
      await toClipboard(copies().then((all) => [...new Set(all.map((one) => one[what]))].join(BETWEEN[what])));
      void showSuccess(s.copied[what](items.length));
    } catch {
      void showError(s.copyFailed);
    }
  };
  return [
    ...targets.map((target): CiteAction => ({
      id: target.kind, group: "document", label: s.citeIn(target.name), run: () => void citeInto(target, refs.split("\n")),
    })),
    { id: "chat", group: "chat", label: s.toChat, run: () => void citeInChat(items) },
    { id: "reference", group: "copy", label: s.copyReference, run: () => void copy("reference") },
    { id: "key", group: "copy", label: s.copyKey, hint: keyed?.refs === refs ? keyed.key : undefined, run: () => void copy("key") },
    { id: "bibtex", group: "copy", label: s.copyBibtex, run: () => void copy("bibtex") },
  ];
}

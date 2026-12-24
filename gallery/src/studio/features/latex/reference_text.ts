/** Ce qu'une fiche montre du document : un bout de LaTeX mis en forme comme en
 *  Lecture, et les lignes d'une référence. */
import type {KatexRenderer, ReadingCitation, ReadingContext} from "./reading";
import {renderLatexReadingBlocks} from "./reading_render";

/** `opening` : seulement le premier paragraphe, jusqu'à sa première formule centrée. */
export type ReferenceText = (source: string, className: string, opening?: boolean) => HTMLElement | null;

/** Rend du LaTeX sans rien à cliquer ; null s'il n'y a rien à lire. */
export function createReferenceText(doc: Document, katex: KatexRenderer, getContext: () => ReadingContext): ReferenceText {
  return (source, className, opening = false) => {
    const blocks = renderLatexReadingBlocks(source, katex, getContext()), first = blocks.find((html) => html.startsWith("<p"));
    const shown = doc.createElement("div");
    shown.className = className;
    shown.innerHTML = opening ? first ?? "" : blocks.join("");
    for (const aside of shown.querySelectorAll(".tex-fn, .tex-notes")) aside.remove();
    const display = opening && shown.querySelector(".tex-eq, .katex-display");
    if (display) {
      const rest = doc.createRange();
      rest.setStartBefore(display);
      rest.setEndAfter(shown.lastChild!);
      rest.deleteContents();
    }
    for (const button of shown.querySelectorAll("button")) button.replaceWith(button.textContent ?? "");
    // Un seul paragraphe : la fiche le coupe au bout de quelques lignes.
    const [only] = shown.children;
    if (only?.tagName === "P" && shown.children.length === 1) shown.replaceChildren(...only.childNodes);
    for (const active of shown.querySelectorAll("[tabindex]")) for (const name of ["tabindex", "role", "title"]) active.removeAttribute(name);
    return shown.textContent?.trim() ? shown : null;
  };
}

/** Le titre, les auteurs, puis la revue, l'année et le DOI. `linked` : l'adresse
 *  s'ouvre d'un clic. */
export function citationLines(doc: Document, entry: ReadingCitation, text: ReferenceText, linked = false): HTMLElement[] {
  const line = (className: string, words: string): HTMLElement => {
    const element = doc.createElement("div");
    element.className = className;
    element.textContent = words;
    return element;
  };
  const lines = [(entry.source && text(entry.source, "tcc-title")) || line("tcc-title", entry.title)];
  if (entry.authors) lines.push(line("tcc-authors", entry.authors));
  const meta = line("tcc-meta", [entry.venue, entry.year].filter(Boolean).join(" · ")), web = /^https?:\/\/(?:www\.)?([^/]+)/i.exec(entry.url ?? "");
  const address = entry.doi ?? (linked ? web?.[1] : undefined);
  if (address) {
    if (meta.textContent) meta.append(" · ");
    if (linked && web) {
      const link = doc.createElement("a");
      link.href = entry.url!;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = address;
      meta.append(link);
    } else meta.append(address);
  }
  if (meta.textContent) lines.push(meta);
  return lines;
}

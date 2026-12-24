/** Les titres d'un .tex, leur numéro et leur place.
 *
 *  Lus dans le texte lui-même, sans attendre l'arbre de syntaxe : une revue les
 *  demande à chaque frappe, jusqu'au bout d'une thèse. */
import {argumentsAt, labelAfter} from "../../studio/features/latex/reading_source.ts";
import {SECTION_RANKS, sectionNumbers} from "../../studio/core/section_numbers.ts";

export interface Section {
  /** Début de sa commande dans le texte. */
  from: number;
  /** Partie -1, chapitre 0, section 1… */
  rank: number;
  /** « 3.2 » ; vide sans numéro. */
  number: string;
  /** Le titre tel qu'il est écrit, commandes comprises, sur une ligne. */
  title: string;
}

/** Ce que le .aux et le préambule du document disent des titres. */
export interface SectionContext {
  references?: Record<string, string>;
  sectionDepth?: number;
}

const COMMAND = /\\(?:(part|chapter|(?:sub){0,2}section)(\*?)(?![a-zA-Z@])|appendix(?![a-zA-Z@])|begin\s*\{(appendi(?:x|ces)|verbatim\*?|lstlisting|minted|comment)\})/g;
const DOCUMENT = /^(?:\\.|[^%\\\n])*?\\begin\s*\{document\}/m;
const DEPTH = /\\setcounter\s*\{secnumdepth\}\s*\{(-?\d+)\}/;

/** Cette commande compte : ni dans un commentaire, ni la suite d'un « \\ ». */
function active(text: string, at: number): boolean {
  return !/^(?:\\[^]|[^%\\])*(?:%|\\$)/.test(text.slice(text.lastIndexOf("\n", at - 1) + 1, at));
}

const oneLine = (title: string): string =>
  title.replace(/(\\[^])|%[^\n]*(?:\n\s*|$)|\s+/g, (blank, escaped?: string) => escaped ?? (blank[0] === "%" ? "" : " ")).trim();

export function readSections(text: string, {references = {}, sectionDepth}: SectionContext = {}): Section[] {
  const start = DOCUMENT.exec(text), opening = start ? start.index + start[0].length : 0, declared = DEPTH.exec(text.slice(0, opening))?.[1];
  const found: Array<Section & {starred: boolean; label?: string; appendix: boolean}> = [];
  let appendix = false;
  COMMAND.lastIndex = opening;
  for (let hit = COMMAND.exec(text); hit; hit = COMMAND.exec(text)) {
    const [, name, star, environment] = hit;
    if (!active(text, hit.index)) continue;
    if (environment && !environment.startsWith("appendi")) {
      const end = text.indexOf(`\\end{${environment}}`, COMMAND.lastIndex);
      if (end < 0) break;
      COMMAND.lastIndex = end;
    } else if (!name) appendix = true;
    else {
      const args = argumentsAt(text, COMMAND.lastIndex);
      args.option();
      const title = args.group();
      if (title === undefined) continue;
      const first = appendix && !star && /^(?:chapter|section)$/.test(name);
      if (first) appendix = false;
      found.push({from: hit.index, rank: SECTION_RANKS[name] ?? -1, number: "", title: oneLine(title), starred: !!star, appendix: first,
        label: /\\label\s*\{([^{}]*)\}/.exec(title)?.[1] ?? labelAfter(text, args.at)});
      COMMAND.lastIndex = args.at;
    }
  }
  const numbers = sectionNumbers({
    whole: start !== null, references, chapters: start !== null && found.some((section) => !section.rank),
    depth: declared === undefined ? sectionDepth : Number(declared),
  });
  return found.map(({from, rank, title, starred, label, appendix: first}) =>
    ({from, rank, title, number: starred || rank < 0 ? "" : numbers.next(rank, {label, appendix: first})}));
}

/** La section où tombe cette position : le dernier titre ouvert avant elle. */
export function sectionAt(sections: readonly Section[], position: number): Section | null {
  let low = 0, high = sections.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sections[middle].from < position) low = middle + 1;
    else high = middle;
  }
  return sections[low - 1] ?? null;
}

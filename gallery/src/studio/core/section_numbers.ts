/** Les numéros des titres, comme la classe les compte : le mode Lecture et la
 *  revue d'un .tex disent le même.
 *
 *  Un document entier compte depuis son début. Un fragment inclus ne sait pas où
 *  il commence : le .aux le dit à son premier titre étiqueté. Avant, pas de numéro
 *  plutôt qu'un faux. */
export interface SectionRules {
  /** Un document entier, de \begin{document} à \end{document}. */
  whole: boolean;
  /** Sa classe a des chapitres. */
  chapters: boolean;
  /** Les numéros du .aux, par étiquette. */
  references: Record<string, string>;
  /** Dernier rang numéroté, quand le document le dit (secnumdepth). */
  depth?: number;
}

/** Rang d'un titre dans la numérotation : chapitre 0, section 1, puis 2 et 3. */
export const SECTION_RANKS: Record<string, number> = {chapter: 0, section: 1, subsection: 2, subsubsection: 3};

const letter = (count: number): string => String.fromCharCode(64 + count);
/** Chapitre 2 → « 2. », annexe B → « B. » : ce qui précède le numéro d'une figure. */
export const chapterPrefix = (count: number, appendix: boolean): string => (count ? `${appendix ? letter(count) : count}.` : "");

export interface SectionNumbers {
  /** Le numéro du titre numéroté qui suit ; vide quand il n'en montre pas, ou
   *  qu'on ne le sait pas encore. `appendix` : le premier après \appendix. */
  next(rank: number, title?: {label?: string; appendix?: boolean}): string;
  /** Le chapitre où l'on est, devant un numéro de figure. */
  chapter(): string;
}

export function sectionNumbers({whole, chapters, references, depth}: SectionRules): SectionNumbers {
  let letters = false, placed = whole;
  const counts = [0, 0, 0, 0];
  return {
    next(rank, {label, appendix} = {}) {
      if (appendix) { letters = placed = true; counts.fill(0); }
      counts[rank]! += 1;
      const known = whole ? undefined : /^(?:[A-Z]|\d+)(?:\.\d+)*$/.exec(references[label ?? ""] ?? "")?.[0].split(".");
      if (known && (known.length === rank || known.length === rank + 1)) {
        placed = true; chapters = known.length > rank; letters = /[A-Z]/.test(known[0]!);
        known.forEach((part, at) => { counts[at + (chapters ? 0 : 1)] = /[A-Z]/.test(part) ? part.charCodeAt(0) - 64 : Number(part); });
      }
      counts.fill(0, rank + 1);
      if (!placed || rank > (depth ?? (chapters ? 2 : 3))) return "";
      const from = chapters ? 0 : 1, top = counts[from]!;
      return [letters && top ? letter(top) : top, ...counts.slice(from + 1, rank + 1)].join(".");
    },
    chapter: () => (placed ? chapterPrefix(counts[0]!, letters) : ""),
  };
}

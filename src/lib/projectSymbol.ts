// Symbole d'un projet sans icône : deux lettres, comme un élément chimique
// (« Gl », « Pr »). Avec une seule initiale, deux projets en G devenaient deux
// tuiles identiques dans la colonne repliée. Deux projets n'ont jamais le même
// symbole tant que leurs noms le permettent.
import { projectName } from "./projectsHome";

type Naming = { name?: string; label?: string };

const LETTER = /[\p{L}\p{N}]/u;

const element = (first: string, second = "") => first.toLocaleUpperCase() + second.toLocaleLowerCase();

/** Symboles possibles d'un nom, du plus naturel au plus lointain. */
function candidates(name: string): string[] {
  const chars = [...name].filter((char) => LETTER.test(char));
  if (chars.length < 2) return [chars[0]?.toLocaleUpperCase() ?? "?"];
  // « 2026 » : la fin distingue une année de la suivante, pas le début
  if (chars.every((char) => /\p{N}/u.test(char))) {
    const pairs = chars.slice(1).map((char, i) => chars[i] + char);
    return [...new Set(pairs.reverse())];
  }
  const [first, ...rest] = chars;
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return [...new Set([
    element(first, rest[0]),
    ...words.slice(1).map((word) => element(first, [...word][0])),
    element(first, rest[rest.length - 1]),
    ...rest.map((char) => element(first, char)),
  ])];
}

/** Deux caractères choisis par la personne : ils passent avant le calcul. */
function chosen(meta: Naming | undefined): string | null {
  const label = meta?.label?.trim();
  return label && !label.startsWith("icon:") && [...label].length <= 2 ? label : null;
}

/** Symbole de chaque projet sans icône. L'ordre de calcul est celui des
 *  chemins, pas celui de la colonne : glisser un projet ne change pas son
 *  symbole, ni celui de ses voisins. */
export function projectSymbols(
  projects: readonly string[],
  meta: Readonly<Record<string, Naming | undefined>>,
): Record<string, string> {
  const symbols: Record<string, string> = {};
  const taken = new Set<string>();
  const waiting: string[] = [];
  for (const root of [...new Set(projects)].sort()) {
    if (meta[root]?.label?.startsWith("icon:")) continue;
    const own = chosen(meta[root]);
    if (!own) { waiting.push(root); continue; }
    symbols[root] = own;
    taken.add(own);
  }
  for (const root of waiting) {
    const options = candidates(projectName(root, meta[root]));
    const symbol = options.find((option) => !taken.has(option)) ?? options[0];
    symbols[root] = symbol;
    taken.add(symbol);
  }
  return symbols;
}

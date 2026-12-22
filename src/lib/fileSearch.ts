/** Chercher un fichier par ce qu'on en tape : la palette ⌘K et le « @ » du
 *  composeur classent de la même façon. */

/** Sans accents ni majuscules : « reglages » retrouve « Réglages ». */
export const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const isWordStart = (text: string, index: number) => index === 0 || /[^\p{L}\p{N}]/u.test(text[index - 1]);

/** Note d'un mot cherché. Le nom prime : au début, au début d'un mot, n'importe
 *  où ; ce qui situe la rangée (dossier, auteurs) ne fait que la repêcher. Les
 *  lettres éparses comptent en dernier, sous LOOSE. 0 : le mot n'y est pas. */
const LOOSE = 10;
function termScore(term: string, name: string, rest: string): number {
  const at = name.indexOf(term);
  if (at >= 0) return (at === 0 ? 60 : isWordStart(name, at) ? 50 : 40) - Math.min(8, name.length / 8);
  if (rest.includes(term)) return 20;
  let from = 0;
  for (const letter of term) {
    from = name.indexOf(letter, from) + 1;
    if (from === 0) return 0;
  }
  return LOOSE - Math.min(8, name.length / 8);
}

/** Chaque mot doit s'y trouver ; `name` et `rest` déjà passés par fold(). */
export function score(terms: string[], name: string, rest: string): number {
  let total = 0;
  for (const term of terms) {
    const found = termScore(term, name, rest);
    if (!found) return 0;
    total += found;
  }
  return total / terms.length;
}

export const termsOf = (query: string) => fold(query).split(/\s+/).filter(Boolean);

export type Scored<T> = { item: T; score: number };

/** Les meilleures d'abord. Les lettres éparses ne servent que si aucun nom ne
 *  contient ce qui est tapé. */
export function best<T>(found: Scored<T>[], limit: number): Scored<T>[] {
  const sorted = found.sort((a, b) => b.score - a.score);
  const written = sorted.filter((entry) => entry.score > LOOSE);
  return (written.length ? written : sorted).slice(0, limit);
}

/** Fichiers écrits par la galerie elle-même : personne ne les cherche. */
const GENERATED = /(^|\/)figures_(index\.html|data\.json)$/;

type Entry = { path: string; name: string; whole: string };

const entryOf = (path: string): Entry => {
  const whole = fold(path);
  return { path, whole, name: whole.slice(whole.lastIndexOf("/") + 1) };
};
const shortFirst = (a: Entry, b: Entry) => a.whole.length - b.whole.length;

function foldersOf(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const path of paths) {
    // un dossier déjà vu a déjà donné ses parents
    for (let at = path.lastIndexOf("/"); at > 0 && !seen.has(path.slice(0, at)); at = path.lastIndexOf("/", at - 1)) {
      seen.add(path.slice(0, at));
    }
  }
  return [...seen];
}

/** Recherche dans TOUS les fichiers du projet (50 000 au plus) et leurs
 *  dossiers. Chaque index se bâtit à la première lettre, une seule fois. */
export function fileSearch(paths: readonly string[]) {
  let files: Entry[] | null = null;
  let folders: Entry[] | null = null;
  return {
    /** Entre deux noms voisins, un fichier de `recent` passe devant. */
    files(query: string, limit: number, recent: readonly string[] = []): Scored<string>[] {
      files ??= paths.filter((path) => !GENERATED.test(path)).map(entryOf).sort(shortFirst);
      const terms = termsOf(query);
      const near = new Set(recent);
      const found: Scored<string>[] = [];
      for (const { path, name, whole } of files) {
        const value = score(terms, name, whole);
        if (value) found.push({ item: path, score: value > LOOSE && near.has(path) ? value + 4 : value });
      }
      return best(found, limit);
    },
    /** Sans rien de tapé : les dossiers de plus haut niveau. */
    folders(query: string, limit: number): string[] {
      folders ??= foldersOf(paths).map(entryOf).sort(shortFirst);
      const terms = termsOf(query);
      if (!terms.length) return folders.slice(0, limit).map(({ path }) => path);
      const found = folders.map(({ path, name, whole }) => ({ item: path, score: score(terms, name, whole) }));
      return best(found.filter((entry) => entry.score > LOOSE), limit).map(({ item }) => item);
    },
  };
}

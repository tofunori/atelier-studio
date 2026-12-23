// Ce que dit la ligne d'une pensée, repliée ou non.
//
// Codex titre chaque étape de sa pensée (« **Lecture du réducteur** », seul sur
// sa ligne) : en direct, la ligne porte le titre en cours ; la pensée finie les
// porte tous. Les autres agents pensent en prose : en direct, la ligne montre le
// passage qui s'écrit, et finie, son début. Un passage change au début d'une
// phrase, et au plus tous les 200 caractères : l'aperçu suit l'écriture sans
// défiler.

const TITLE = /^[^\S\n]*\*\*([^*\n]+)\*\*[^\S\n]*$/gmu;
const SENTENCE_END = /[.!?…]["»”')\]]*\s+|\n+/gu;
/** Longueur minimale d'un passage, et de ce qui le suit pour en changer. */
const PASSAGE = 200;
const NEXT_PASSAGE = 24;

/** Le texte tel qu'on le lit : sans marque de liste ni de titre, sans gras. Le
 * code en ligne garde ses accents graves, mis en forme par l'appelant. */
function readable(text: string): string {
  return text
    .replace(/^\s*(?:#{1,6}|[-*•]|\d+[.)])\s+/u, "")
    .replace(/\*\*/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function currentPassage(text: string): string {
  let start = 0;
  for (const match of text.matchAll(SENTENCE_END)) {
    const next = match.index + match[0].length;
    if (next - start >= PASSAGE && text.length - next >= NEXT_PASSAGE) start = next;
  }
  return text.slice(start);
}

export function thoughtPreview(text: string, live = false): string {
  const titles = [...text.matchAll(TITLE)].map((match) => readable(match[1])).filter(Boolean);
  if (titles.length) return live ? titles[titles.length - 1] : titles.join(" · ");
  return readable(live ? currentPassage(text) : text);
}

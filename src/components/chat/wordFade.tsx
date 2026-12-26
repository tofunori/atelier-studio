import { Fragment, type ReactNode } from "react";
import { FADE_WINDOW } from "../../lib/rehypeWordFade";

const SPACE = /\s/;

/** Les derniers mots du texte entier, même si plusieurs lignes ou fragments
 * en gras se succèdent. Ne parcourir que cette fin, sans découper le préfixe. */
export function fadeStart(text: string): number {
  let at = text.length;
  while (at && SPACE.test(text[at - 1])) at--;
  for (let n = 0; at && n < FADE_WINDOW; n++) {
    while (at && !SPACE.test(text[at - 1])) at--;
    while (at && SPACE.test(text[at - 1])) at--;
  }
  return at;
}

/** Un nœud pour la partie déjà lue. Lier chaque blanc au mot qui le suit
 * conserve les deux nœuds et la sélection quand la fenêtre avance. Les clés
 * sont les positions dans le paragraphe, pas dans la fenêtre. */
export function fadingWords(text: string, from: number, offset = 0): ReactNode[] {
  if (from >= offset + text.length) return [text];
  let at = Math.max(0, from - offset);
  const parts: ReactNode[] = at ? [text.slice(0, at)] : [];
  const word = /\S+/g;
  word.lastIndex = at;
  for (let match = word.exec(text); match; match = word.exec(text)) {
    parts.push(<Fragment key={offset + match.index}>{text.slice(at, match.index)}<span className="sw">{match[0]}</span></Fragment>);
    at = word.lastIndex;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

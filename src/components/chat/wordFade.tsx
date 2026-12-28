import { createRef, Fragment, PureComponent, type ReactNode } from "react";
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

// Partie déjà lue et mots encore animés échangent du texte quand la
// fenêtre avance. Le navigateur ramène alors une sélection à zéro ou au
// bord du paragraphe. Compter en unités UTF-16 comme les offsets natifs.
type Props = { text: string; fade: boolean };
type Boundary = number | { node: Text; data: string; offset: number };
type Snapshot = { anchor: Boundary | null; focus: Boundary | null } | null;
type Point = [Node, number];

function position(p: HTMLParagraphElement, node: Node, offset: number): Boundary | null {
  // Un déplacement de la rangée peut aussi détacher l'autre extrémité.
  if (!p.contains(node)) return node instanceof Text ? { node, data: node.data, offset } : null;
  if (node instanceof Text) {
    // Un préfixe parfois très long et au plus 40 mots avec leurs espaces.
    // Additionner leurs longueurs sans copier le texte du paragraphe.
    const walker = p.ownerDocument.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n === node) return offset;
      offset += (n as Text).length;
    }
    return null;
  }
  const range = p.ownerDocument.createRange();
  range.setStart(p, 0);
  range.setEnd(node, offset);
  return range.toString().length;
}

function point(p: HTMLParagraphElement, index: Boundary, node: Node, offset: number): Point | null {
  if (typeof index !== "number") {
    const saved = index.node;
    return saved.isConnected && saved.ownerDocument === p.ownerDocument && saved.data === index.data
      ? [saved, index.offset] : null;
  }
  const walker = p.ownerDocument.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const length = (n as Text).length;
    if (index < length) return [n, index];
    if (index === length) {
      // Début de mot et fin de l’espace précédent ont le même indice.
      // Si le mot est intact, ne pas déplacer le point sur son voisin.
      if (offset === 0 && walker.nextNode() === node) return [node, 0];
      return [n, index];
    }
    index -= length;
  }
  return null;
}

function paragraph(block: string) {
  // CommonMark retire les espaces ASCII autour du paragraphe, mais une
  // espace insécable après le dernier mot fait partie du texte à copier.
  let end = block.length;
  while (end && block[end - 1] === " ") end--;
  return block.slice(0, end).trimStart();
}

// getSnapshotBeforeUpdate lit le passage à la dernière occasion avant
// la mise à jour du DOM, sans écouter le document entre deux publications.
export class PlainParagraph extends PureComponent<Props, object, Snapshot> {
  private readonly host = createRef<HTMLParagraphElement>();

  getSnapshotBeforeUpdate(previous: Props): Snapshot {
    const p = this.host.current;
    if (!p) return null;
    const s = p.ownerDocument.getSelection();
    if (!s?.anchorNode || !s.focusNode || s.isCollapsed) return null;
    if (!p.contains(s.anchorNode) && !p.contains(s.focusNode)) return null;
    if (!paragraph(this.props.text).startsWith(paragraph(previous.text))) return null;
    return {
      anchor: position(p, s.anchorNode, s.anchorOffset),
      focus: position(p, s.focusNode, s.focusOffset),
    };
  }

  componentDidUpdate(_props: Props, _state: object, before?: Snapshot) {
    if (!before) return;
    const { anchor, focus } = before;
    // React garde le dernier instantané. Libérer la référence extérieure
    // dès maintenant, même si ce paragraphe ne change plus.
    before.anchor = before.focus = null;
    const p = this.host.current;
    if (!p) return;
    const s = p.ownerDocument.getSelection();
    if (!s?.anchorNode || !s.focusNode || anchor == null || focus == null) return;
    const a = point(p, anchor, s.anchorNode, s.anchorOffset);
    const b = point(p, focus, s.focusNode, s.focusOffset);
    if (!a || !b) return;
    if (s.anchorNode !== a[0] || s.anchorOffset !== a[1] || s.focusNode !== b[0] || s.focusOffset !== b[1]) {
      s.setBaseAndExtent(...a, ...b);
    }
  }

  render() {
    const text = paragraph(this.props.text);
    return <p ref={this.host}>{this.props.fade ? fadingWords(text, fadeStart(text)) : text}</p>;
  }
}

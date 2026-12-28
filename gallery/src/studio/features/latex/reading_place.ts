/** Où l'on en est dans la Lecture : la même phrase à la même hauteur quand on
 *  passe du source à la prose et retour, et rien qui bouge sous les yeux quand
 *  la prose change de taille.
 *
 *  Les deux vues n'ont ni les mêmes lignes ni la même largeur, et la prose n'a
 *  pas les commandes. On passe de l'une à l'autre par les mots eux-mêmes. */
import type {StudioEditor, StudioPlace} from "../../core/editor_contract";
import {rangeOf} from "./prose_selection";
import {boxOf, isResting} from "./reading_rest";

/** Un bloc affiché et la ligne du source où il commence (à partir de 1). */
export interface ProseBlock {line: number; node: HTMLElement}

export interface ReadingPlaceOptions {
  prose: HTMLElement;
  /** Le panneau où elle défile. */
  pane: HTMLElement;
  getEditor(): StudioEditor | null;
  /** Dans l'ordre de la page. */
  blocks(): readonly ProseBlock[];
  /** On va mesurer dans ce bloc : il doit être en forme, et ses abords aussi. */
  attend?(block: HTMLElement): void;
}

export interface ReadingPlace {
  /** La rangée du source qu'on lit : celle du curseur si elle se voit, sinon
   *  celle du milieu, par le début de son paragraphe quand il est à l'écran. */
  here(): StudioPlace | null;
  /** Met cette rangée du source à cette hauteur. */
  show(place: StudioPlace): void;
  /** Redessine la prose sans déplacer ce qu'on lit. `redraw` rend les blocs dont
   *  le texte a changé sur place. Vrai s'il a fallu défiler. */
  hold(redraw: () => ReadonlySet<HTMLElement>): boolean;
  /** On vient d'agir sur ce bloc : jusqu'au prochain défilement, c'est lui qui
   *  reste où il est, et non le milieu de l'écran. */
  stayOn(block: HTMLElement): void;
  /** À chaque défilement : le bloc qu'on lit désormais. Vrai s'il a fallu
   *  corriger la place au passage. */
  note(): boolean;
  /** La prose a changé de taille toute seule (une image arrive, la colonne
   *  s'élargit). Vrai s'il a fallu défiler. */
  settle(): boolean;
}

/** Ce qu'on tient en place : un bloc, la part déjà passée et sa hauteur dans la
 *  prose, qui ne dépend pas du défilement. */
interface Mark {node: HTMLElement; part: number; at: number; provisional?: boolean}

/** Les mots qui suivent ce point dans un texte, retrouvés dans l'autre. Cinq
 *  d'affilée, trois à défaut : une commande, une citation ou une formule en
 *  chemin ne fait que décaler la recherche. */
export function samePassage(text: string, from: number, other: string, near: number): {here: number; there: number} | null {
  const words = [...text.slice(from, from + 600).matchAll(/[^\s~]+/g)];
  for (const count of [5, 3]) {
    for (let k = 0; k + count <= words.length; k++) {
      const pattern = words.slice(k, k + count).map(([word]) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s~]+");
      let there = -1;
      for (const {index} of other.matchAll(new RegExp(pattern, "g"))) {
        if (there < 0 || Math.abs(index! - near) < Math.abs(there - near)) there = index!;
      }
      if (there >= 0) return {here: from + words[k]!.index!, there};
    }
  }
  return null;
}

export function createReadingPlace({prose, pane, getEditor, blocks, attend}: ReadingPlaceOptions): ReadingPlace {
  const doc = prose.ownerDocument;
  let mark: Mark | null = null;
  /** Où notre dernière correction a laissé le défilement. */
  let ours = -1;
  /** La dernière place demandée par `show` : tant que rien n'a bougé depuis,
   *  c'est elle qu'on rend, sans l'arrondi de l'aller et du retour. */
  let shown: {place: StudioPlace; scroll: number; source: string; caret: string} | null = null;

  const screen = (): {top: number; bottom: number} => {
    const {top} = pane.getBoundingClientRect();
    return {top, bottom: top + pane.clientHeight};
  };
  /** Rang du premier bloc qui finit sous cette hauteur, à défaut le dernier. */
  const rankAt = (y: number): number => {
    const list = blocks();
    let low = 0, high = list.length - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (boxOf(list[middle]!.node).bottom > y) high = middle; else low = middle + 1;
    }
    return low;
  };
  const heightOf = ({node, part}: Pick<Mark, "node" | "part">): number => {
    const {top, height} = boxOf(node);
    return top + height * part - pane.getBoundingClientRect().top + pane.scrollTop;
  };
  const markOf = (node: HTMLElement, y: number): Mark => {
    const {top, height} = boxOf(node);
    const part = top < y && height ? Math.min(1, (y - top) / height) : 0;
    return {node, part, at: heightOf({node, part})};
  };
  /** Le bloc du milieu, d'abord par son début quand on le voit. */
  const readingMark = (): Mark | null => {
    const list = blocks(), {top, bottom} = screen();
    if (!list.length || bottom <= top) return null;
    const {node} = list[rankAt((top + bottom) / 2)]!, start = boxOf(node).top;
    const point = markOf(node, start >= top && start < bottom ? start : (top + bottom) / 2);
    if (isResting(node)) point.provisional = true;
    return point;
  };
  /** WebKit défile par pixels entiers et coupe ce qui dépasse : on va au plus
   *  près. Écrire `scrollTop`, même à sa valeur, arrête un défilement doux. */
  const scrollBy = (pixels: number): boolean => {
    const by = Math.round(pixels);
    if (by) pane.scrollTop += by;
    return by !== 0;
  };

  /** Les lignes du source que ce bloc montre. */
  const sourceOf = (editor: StudioEditor, rank: number): {start: number; text: string} => {
    const {line, node} = blocks()[rank]!, next = blocks()[rank + 1]?.line ?? editor.lineCount() + 1;
    const end = Math.max(line, Math.min(editor.lineCount(), Number(node.dataset.lineEnd) || next - 1));
    const from = {line: line - 1, ch: 0}, to = {line: end - 1, ch: editor.getLine(end - 1)?.length ?? 0};
    return {start: editor.indexFromPos(from), text: editor.getRange(from, to)};
  };
  /** Hauteur dans la fenêtre du signe à cette place dans le texte d'un bloc. */
  const topOf = (node: HTMLElement, offset: number): number => {
    const length = node.textContent?.length ?? 0, at = Math.max(0, Math.min(length - 1, offset));
    if (at > 0) {
      const row = rangeOf([node], {from: at, to: at + 1})?.getClientRects()[0];
      if (row) return row.top;
    }
    const {top, height} = node.getBoundingClientRect();
    return top + (length ? at / length : 0) * height;
  };
  /** Rang du bloc qui montre cette ligne du source (à partir de 0) ; -1 avant le premier. */
  const rankOf = (line: number): number => {
    const list = blocks();
    let low = 0, high = list.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (list[middle]!.line <= line + 1) low = middle + 1; else high = middle;
    }
    return low - 1;
  };
  /** Hauteur dans la fenêtre de ce point du source, que montre le bloc de ce rang. */
  const topOfSource = (editor: StudioEditor, rank: number, {line, ch}: StudioPlace["position"]): number => {
    const {node} = blocks()[rank]!, {start, text} = sourceOf(editor, rank);
    const at = Math.min(text.length, editor.indexFromPos({line, ch}) - start), length = node.textContent?.length ?? 0;
    if (!text.slice(0, at).trim()) return topOf(node, 0);
    const near = Math.round(at / text.length * length), same = samePassage(text, at, node.textContent ?? "", near);
    return topOf(node, same ? Math.max(0, same.there - (same.here - at)) : near);
  };

  const here = (): StudioPlace | null => {
    const editor = getEditor(), list = blocks(), {top, bottom} = screen();
    if (!editor || !list.length || bottom <= top) return null;
    const caret = editor.getCursor();
    if (shown && Math.abs(pane.scrollTop - shown.scroll) < 1 && shown.caret === `${caret.line}:${caret.ch}` && shown.source === editor.getValue()) return shown.place;
    // Un bloc qui dort est hors de l'écran, et rien ne s'y mesure.
    const caretRank = rankOf(caret.line), caretTop = caretRank < 0 || isResting(list[caretRank]!.node) ? null : topOfSource(editor, caretRank, caret);
    if (caretTop !== null && caretTop >= top && caretTop < bottom - 16) return {position: caret, top: caretTop};
    const middle = (top + bottom) / 2, rank = rankAt(middle), {node, line} = list[rank]!, start = node.getBoundingClientRect().top;
    const beginning = {position: {line: line - 1, ch: 0}, top: start};
    if (start >= top) return beginning;
    // Un paragraphe plus haut que l'écran : la rangée du milieu, par ses mots.
    const box = prose.getBoundingClientRect(), {paddingLeft} = doc.defaultView!.getComputedStyle(prose);
    const spot = doc.caretRangeFromPoint?.(box.left + Number.parseFloat(paddingLeft) + 2, middle);
    if (!spot || !node.contains(spot.startContainer)) return beginning;
    const before = doc.createRange();
    before.setStart(node, 0);
    before.setEnd(spot.startContainer, spot.startOffset);
    const text = node.textContent ?? "", offset = before.toString().length, source = sourceOf(editor, rank);
    const same = samePassage(text, offset, source.text, offset / Math.max(1, text.length) * source.text.length);
    return same ? {position: editor.posFromIndex(source.start + same.there), top: topOf(node, same.here)} : beginning;
  };

  const settle = (): boolean => {
    // Onglet caché : plus rien n'a de hauteur, la place attend le retour.
    if (!pane.clientHeight) return false;
    if (!mark?.node.isConnected) { mark = readingMark(); return false; }
    const still = shown && Math.abs(pane.scrollTop - shown.scroll) < 1;
    const at = heightOf(mark), off = at - mark.at, before = pane.scrollTop, moved = scrollBy(off);
    // Ce qui manque au pixel près se rattrape la fois d'après ; ce qui bute sur
    // le bord de la page, non.
    const rest = off - (pane.scrollTop - before);
    mark.at = Math.abs(rest) < 1 ? at - rest : at;
    // Après un grand défilement, la première mesure portait sur une
    // estimation. Fixer le repère visible dès le réveil, avant qu'une image
    // ne déplace le texte de toute la fraction estimée de sa hauteur.
    if (mark.provisional && !isResting(mark.node)) {
      const visible = readingMark();
      if (visible) {
        visible.at -= at - mark.at; // garder la fraction de pixel à rattraper
        mark = visible;
      }
    }
    if (moved) ours = pane.scrollTop;
    if (still) shown!.scroll = pane.scrollTop;
    return moved;
  };
  // Une image a pu arriver depuis la dernière fois : changer de repère sans en
  // tenir compte garderait le décalage. Le défilement que produit une correction
  // n'est pas un geste : le repère reste, avec la fraction de pixel qu'on lui doit.
  const note = (): boolean => {
    const gesture = pane.scrollTop !== ours, moved = settle();
    if (gesture && pane.clientHeight) { mark = readingMark(); ours = -1; }
    return moved;
  };
  const onScreen = ({node}: Mark): boolean => {
    const {top, bottom} = screen(), box = node.getBoundingClientRect();
    return node.isConnected && box.bottom > top && box.top < bottom;
  };
  return {
    here,
    show(place) {
      const editor = getEditor(), rank = rankOf(place.position.line);
      if (!editor || rank < 0) pane.scrollTop = 0;
      else {
        attend?.(blocks()[rank]!.node);
        const {top: high, bottom} = screen();
        scrollBy(topOfSource(editor, rank, place.position) - Math.max(high + 12, Math.min(bottom - 40, place.top)));
        const caret = editor.getCursor();
        shown = {place, scroll: pane.scrollTop, source: editor.getValue(), caret: `${caret.line}:${caret.ch}`};
      }
      // Ce qu'on tenait avant a pu changer de place pendant que la Lecture était fermée.
      mark = readingMark();
    },
    hold(redraw) {
      const first = mark && onScreen(mark) ? mark : readingMark(), list = blocks();
      // Le bloc qu'on lit, à défaut ceux d'au-dessus, puis ceux d'en dessous :
      // la page ne garde que ceux dont le texte n'a pas changé.
      const rank = first ? list.findIndex(({node}) => node === first.node) : -1;
      const near = rank < 0 ? [] : [...list.slice(Math.max(0, rank - 40), rank).reverse(), ...list.slice(rank + 1, rank + 10)];
      // Ce qui manquait déjà au premier leur manque aussi.
      const owed = first ? heightOf(first) - first.at : 0;
      const marks = first ? [first, ...near.map(({node}) => { const one = markOf(node, -Infinity); return {...one, at: one.at - owed}; })] : [];
      const rewritten = redraw();
      mark = marks.find(({node}) => node.isConnected && !rewritten.has(node)) ?? null;
      return settle();
    },
    stayOn(block) { mark = markOf(block, -Infinity); },
    note,
    settle,
  };
}

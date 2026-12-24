/** La place du texte à l'écran : la tenir pendant que la page change, ou amener
 *  un passage sous les yeux. Rien ne bouge de soi-même.
 *
 *  CodeMirror garde en place la ligne du HAUT de l'écran. Quand l'agent écrit
 *  entre elle et la phrase en cours, c'est la phrase qui s'en va : de 60 à
 *  1 000 pixels mesurés sur un chapitre. Ici on retient la rangée du curseur
 *  (le milieu de l'écran quand il est ailleurs) et on la remet à sa hauteur
 *  AVANT que l'écran ne soit repeint : attendre une ou deux images, comme
 *  avant, montrait d'abord la page au mauvais endroit. */
import {EditorSelection, type Extension} from "@codemirror/state";
import {type BlockInfo, BlockType, EditorView, ViewPlugin} from "@codemirror/view";
import {moved} from "./line_follower.ts";

/** Une rangée du texte, celle du caractère d'avant (-1) ou d'après (1) cette
 *  position, et sa hauteur dans la fenêtre. `caret` : elle suit le curseur. */
interface Place {position: number; side: -1 | 1; top: number; caret?: boolean}

export interface HeldPlace {
  extension: Extension;
  /** Change la page (texte, revue, largeur…) sans déplacer ce qu'on lit. */
  hold(change: () => void): void;
  /** Jusqu'à ce qu'on relâche, ce qui ne bouge pas est le texte juste au-dessus
   *  de ce passage ou, s'il est hors de l'écran, celui juste en dessous. */
  pin(from: number, to: number): () => void;
  /** Met la rangée de ce signe à cette hauteur de la fenêtre. */
  bring(position: number, top: number): void;
  /** Va ailleurs. Quand un volet s'ouvre ou se ferme dans la même image, y
   *  retourne une fois la largeur connue. */
  go(move: () => void): void;
  /** Sans attendre : avant de lire l'écran. */
  settle(): void;
}

/** Ce que l'éditeur montre, en pixels de la fenêtre. */
export function screenOf(view: EditorView): {top: number; bottom: number} {
  const top = view.scrollDOM.getBoundingClientRect().top;
  return {top, bottom: top + view.scrollDOM.clientHeight * view.scaleY};
}

/** Ce qui s'empile dans une ligne. En « texte fluide » un paragraphe entier est
 *  une seule ligne, que la revue coupe en ancien texte, texte et décision. */
export function stackAt(view: EditorView, position: number): readonly BlockInfo[] {
  const line = view.lineBlockAt(position);
  return typeof line.type === "number" ? [line] : line.type;
}

/** Haut et bas d'un passage, avec l'ancien texte affiché au-dessus et la rangée
 *  de décision en dessous ; juste sous l'ancien texte quand rien ne l'a
 *  remplacé. Loin de l'écran, une estimation. */
export function boxOf(view: EditorView, from: number, to: number): {top: number; bottom: number} {
  const end = view.state.doc.lineAt(to).to, start = view.documentTop;
  const first = stackAt(view, from), last = stackAt(view, end);
  const [old, below] = first.filter(part => part.type === BlockType.WidgetBefore && part.from === from);
  const decision = below || last.find(part => part.type === BlockType.WidgetAfter && part.from === end);
  const text = (stack: readonly BlockInfo[], position: number) =>
    stack.find(part => part.type === BlockType.Text && part.to >= position) || stack[0];
  return {
    top: (!old && view.coordsAtPos(from, 1)?.top) || start + (old || text(first, from)).top * view.scaleY,
    bottom: (!decision && view.coordsAtPos(to, -1)?.bottom) || start + (decision || text(last, to)).bottom * view.scaleY,
  };
}

/** CodeMirror mesure la page maintenant, au lieu d'attendre l'image suivante. */
export function measureNow(view: EditorView): void {
  view.requestMeasure();
  view.lineBlockAtHeight(0);
}

/** Fait défiler l'éditeur, au pixel entier le plus proche : WebKit coupe ce qui
 *  dépasse, et ces restes s'ajoutaient d'un geste à l'autre. Faux quand il y est
 *  déjà, ou qu'il ne peut pas aller plus loin. */
function scrollBy(view: EditorView, pixels: number): boolean {
  const before = view.scrollDOM.scrollTop, by = Math.round(pixels / view.scaleY);
  if (by) view.scrollDOM.scrollTop = before + by;
  return view.scrollDOM.scrollTop !== before;
}

/** Cette rangée, si on la voit en entier. */
function seen(view: EditorView, position: number, side: -1 | 1): Place | null {
  const row = view.coordsAtPos(position, side), screen = screenOf(view);
  return row && row.top > screen.top - 1 && row.bottom < screen.bottom + 1 ? {position, side, top: row.top} : null;
}

function caretAt(view: EditorView): [position: number, side: -1 | 1] {
  const {head, assoc} = view.state.selection.main;
  return [head, assoc < 0 ? -1 : 1];
}

/** Où l'on lit : la rangée du curseur si on la voit. Sinon le milieu de l'écran,
 *  par le début de son paragraphe s'il se voit : des mots changés plus loin ne le
 *  déplacent pas. Rien quand l'éditeur est caché (mode Lecture, onglet fermé). */
export function readingPlace(view: EditorView): Place | null {
  const screen = screenOf(view);
  if (screen.bottom <= screen.top) return null;
  const caret = seen(view, ...caretAt(view));
  if (caret) return {...caret, caret: true};
  const x = view.contentDOM.getBoundingClientRect().left + 1;
  const position = view.posAtCoords({x, y: (screen.top + screen.bottom) / 2}, false);
  const start = seen(view, view.lineBlockAt(position).from, 1), row = view.coordsAtPos(position, 1);
  return start || (row && {position, side: 1, top: row.top});
}

/** Hauteur de cette rangée à présent ; null si elle est trop loin pour être
 *  dessinée. */
function topOf(view: EditorView, {position, side, caret}: Place): number | null {
  const row = caret ? view.coordsAtPos(...caretAt(view)) : view.coordsAtPos(position, side);
  return row && row.top;
}

/** Les panneaux autour de l'éditeur : WebKit les fait défiler pour montrer un
 *  curseur que le texte neuf vient de pousser. */
function keepAround(view: EditorView): () => void {
  const around: {element: Element; top: number; left: number}[] = [];
  const add = (element: Element | null) => { if (element) around.push({element, top: element.scrollTop, left: element.scrollLeft}); };
  for (let element = view.dom.parentElement; element; element = element.parentElement) add(element);
  add(view.dom.ownerDocument.scrollingElement);
  return () => {
    for (const {element, top, left} of around) {
      if (element.scrollTop !== top) element.scrollTop = top;
      if (element.scrollLeft !== left) element.scrollLeft = left;
    }
  };
}

export function heldPlace(getView: () => EditorView): HeldPlace {
  let pending: Place | null = null;
  let pinned: {above: number | null; below: number | null} | null = null;
  /** Où l'on lisait à la dernière image, et le défilement que nous avons posé
   *  nous-mêmes. Quand on apprend que la largeur a changé, il est trop tard pour
   *  regarder : le texte s'est déjà replié autrement. */
  let last: Place | null = null;
  let ours = Number.NaN;
  /** Le saut qu'on vient de demander, tant qu'une image ne l'a pas montré. */
  let going: (() => void) | null = null;
  let note = (): void => {};
  /** La même rangée à moins d'un pixel de là où on la voulait : elle garde cette
   *  hauteur-là, et les restes ne s'ajoutent pas d'un geste à l'autre. */
  const steady = (place: Place | null): Place | null => place && last && place.position === last.position
    && Math.abs(place.top - last.top) < 1 ? {...place, top: last.top} : place;

  /** Au-dessus du passage qu'on décide, rien ne change ; en dessous, le texte
   *  remonte. S'il commence plus haut que l'écran, c'est l'inverse. */
  const aroundPassage = (view: EditorView): Place | null => pinned
    && ((pinned.above !== null && seen(view, pinned.above, -1)) || (pinned.below !== null && seen(view, pinned.below, 1)) || null);

  const putBack = (view: EditorView, place: Place): void => {
    const restoreAround = keepAround(view);
    for (let turn = 0; turn < 6; turn++) {
      measureNow(view);
      const top = topOf(view, place);
      if (top === null) {
        const position = place.caret ? view.state.selection.main.head : place.position;
        view.dispatch({effects: EditorView.scrollIntoView(EditorSelection.cursor(position, place.side), {y: "start", yMargin: place.top - screenOf(view).top})});
      } else if (!scrollBy(view, top - place.top)) break;
    }
    restoreAround();
  };

  const settle = (): void => {
    const place = pending, view = getView();
    pending = null;
    if (!place || !view.scrollDOM.clientHeight) return;
    putBack(view, place);
    last = {...place};
    ours = view.scrollDOM.scrollTop;
    // Une hauteur peut encore se préciser à l'image suivante (WebKit) ; on ne
    // corrige que si personne n'a rien touché entre-temps.
    const {doc, selection} = view.state, scrolled = view.scrollDOM.scrollTop;
    view.requestMeasure({
      key: settle,
      read: () => view.state.doc === doc && view.state.selection.eq(selection) && view.scrollDOM.scrollTop === scrolled
        ? (topOf(view, place) ?? place.top) - place.top : 0,
      write: off => { if (scrollBy(view, off)) ours = view.scrollDOM.scrollTop; },
    });
  };

  /** Le volet du PDF s'ouvre, le chat s'élargit, l'onglet revient : la phrase
   *  qu'on lisait reste à sa hauteur. */
  const onResize = ViewPlugin.define(view => {
    const {scrollDOM} = view;
    let width = scrollDOM.clientWidth, hidden = !width;
    note = () => view.requestMeasure({
      key: onResize,
      // La page a déjà changé, et la place n'est pas encore remise : ce qu'on
      // voit n'est pas ce qu'on lit.
      read: () => !hidden && scrollDOM.clientWidth === width && {place: readingPlace(view)},
      write: seen => { if (seen) { last = steady(seen.place); going = null; } },
    });
    const onScroll = (): void => {
      if (scrollDOM.scrollTop === ours) return;
      // On est allé ailleurs : la place d'avant ne vaut plus rien.
      last = null;
      note();
    };
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      const now = scrollDOM.clientWidth, back = hidden;
      hidden = !now;
      if (hidden || (now === width && !back)) return;
      width = now;
      const again = going;
      going = null;
      if (!last) { note(); return; }
      pending ??= {...last};
      settle();
      if (again) { again(); measureNow(view); }
    }) : null;
    observer?.observe(scrollDOM);
    scrollDOM.addEventListener("scroll", onScroll, {passive: true});
    note();
    return {
      update({docChanged, selectionSet}) { if (docChanged || selectionSet) note(); },
      destroy() { observer?.disconnect(); scrollDOM.removeEventListener("scroll", onScroll); },
    };
  });

  return {
    extension: [onResize, EditorView.updateListener.of(({docChanged, changes}) => {
      if (!docChanged) return;
      for (const place of [pending, last]) if (place) place.position = moved(changes, place.position);
      if (pinned?.above != null) pinned.above = changes.mapPos(pinned.above, -1);
      if (pinned?.below != null) pinned.below = changes.mapPos(pinned.below, 1);
    })],
    hold(change) {
      const view = getView();
      // Plusieurs changements d'affilée (le texte, puis la revue) : la place
      // est celle d'avant le premier.
      if (!pending && view.scrollDOM.clientHeight) {
        measureNow(view);
        pending = aroundPassage(view) || steady(readingPlace(view));
        if (pending) queueMicrotask(settle);
      }
      const restoreAround = keepAround(view);
      try { change(); } finally { restoreAround(); }
    },
    pin(from, to) {
      const {doc} = getView().state, above = doc.lineAt(from).from - 1, below = doc.lineAt(to).to + 1;
      const mine = pinned = {above: above >= 0 ? above : null, below: below <= doc.length ? below : null};
      return () => { if (pinned === mine) pinned = null; };
    },
    bring(position, top) {
      const {top: high, bottom} = screenOf(getView());
      pending = {position, side: 1, top: Math.max(high, Math.min(bottom - getView().defaultLineHeight, top))};
      settle();
    },
    go(move) {
      settle();
      going = move;
      move();
      note();
    },
    settle,
  };
}

/** Amène un passage sous les yeux ; `box` en relit les bords à chaque mesure.
 *  Rien ne bouge s'il se voit déjà en entier, ou en partie quand `part` suffit.
 *  Coupé par un bord, il avance juste assez ; loin, il arrive au milieu ; plus
 *  haut que l'écran, il se présente par son début. */
export function reveal(view: EditorView, box: () => {top: number; bottom: number}, {above = 24, below = 24, part = false} = {}): void {
  let far: boolean | null = null;
  for (let turn = 0; turn < 6; turn++) {
    measureNow(view);
    const screen = screenOf(view);
    if (screen.bottom <= screen.top) return;
    const {top, bottom} = box();
    const high = screen.top + above, low = screen.bottom - below;
    if (far === null) {
      if (top >= high && bottom <= low) return;
      far = bottom <= screen.top || top >= screen.bottom;
      if (part && !far) return;
    }
    const by = bottom - top > low - high ? top - high
      : far ? (top + bottom - high - low) / 2
      : top < high ? top - high : bottom > low ? bottom - low : 0;
    if (Math.abs(by) < 1 || !scrollBy(view, by)) return;
  }
}

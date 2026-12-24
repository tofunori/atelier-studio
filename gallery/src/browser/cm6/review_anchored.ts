/** La revue posée sur le texte : on décide là où l'on est.
 *
 *  - une rangée « Refuser · Accepter » sous chaque passage, marquée sur celui
 *    qu'on lit (dans un .tex, `tex_review.ts` la pose lui-même) ;
 *  - ailleurs que dans un .tex, un trait dans la marge, sur les rangées
 *    VISUELLES de chaque changement : exact au milieu d'une ligne repliée.
 *
 *  Le passage courant est celui qu'on a désigné, sinon celui sous le curseur. */
import {EditorState, StateEffect, StateField, type Extension} from "@codemirror/state";
import {Decoration, EditorView, ViewPlugin, layer, RectangleMarker, type DecorationSet, type ViewUpdate} from "@codemirror/view";
import {measureNow} from "./held_place.ts";
import {changedPart, firstPassageAfter, isOnScreen, nearestPassage, passagesOf, stepPassage} from "./review_place.ts";
import {DecisionRow, type ReviewConfig} from "./review_row.ts";

type MeasureRequest<T> = {read(view: EditorView): T; write(value: T, view: EditorView): void};

/** Le passage désigné : son début, et son rang parmi ceux qui commencent là (un
 *  paragraphe retiré, puis celui qui le suivait). */
export interface ReviewFocus { at: number; nth: number }
export const setReviewFocus = StateEffect.define<ReviewFocus | null>();

const reviewFocus = StateField.define<ReviewFocus | null>({
  create: () => null,
  update(value, tr) {
    // Un clic ou une sélection de l'utilisateur reprend la main : le passage
    // courant redevient celui sous le curseur (Thierry 2026-09-11 — en
    // défilant, la rangée restait sur le passage de ‹ ›, hors écran).
    if (tr.isUserEvent("select")) value = null;
    for (const e of tr.effects) if (e.is(setReviewFocus)) value = e.value;
    return value && tr.docChanged ? {at: tr.changes.mapPos(value.at), nth: value.nth} : value;
  },
});

/** De quoi désigner le passage de ce rang. */
export function focusOn(state: EditorState, rank: number): ReviewFocus | null {
  const passages = passagesOf(state), passage = passages[rank];
  if (!passage) return null;
  let nth = 0;
  while (passages[rank - nth - 1]?.fromB === passage.fromB) nth++;
  return {at: passage.fromB, nth};
}

/** Rang du passage courant ; -1 sans passage. */
export function currentPassage(state: EditorState): number {
  const passages = passagesOf(state), focus = state.field(reviewFocus, false);
  let rank = Math.min(passages.length - 1, firstPassageAfter(passages, focus?.at ?? state.selection.main.head));
  for (let nth = focus?.nth ?? 0; nth > 0 && passages[rank + 1] && passages[rank + 1].fromB === passages[rank].fromB; nth--) rank++;
  return rank;
}

/** Rang du passage qu'on a désigné ; -1 quand c'est le curseur qui dit lequel. */
export const designatedPassage = (state: EditorState): number => state.field(reviewFocus, false) ? currentPassage(state) : -1;

function describe(state: EditorState, rank: number): string {
  const {doc} = state, {from, to} = changedPart(state, rank), passage = passagesOf(state)[rank];
  const first = doc.lineAt(from).number, last = doc.lineAt(Math.max(from, to - 1)).number;
  const where = first === last ? `l. ${first}` : `l. ${first}–${last}`;
  if (passage.fromB === passage.toB) return `${where} · suppression`;
  // Pas de décompte des fragments : le diff de mots en produit plus que de
  // retouches réelles, et un nombre qui ne correspond à rien de visible
  // trouble plus qu'il n'aide (Thierry 2026-09-10).
  return last > first ? `${where} · ${last - first + 1} lignes` : where;
}

/** Une rangée SOUS chaque bloc. Un texte retiré n'a plus de ligne à lui : elle
 *  vient juste après l'ancienne version, et ne coupe pas la suite. */
function decisionRows(state: EditorState, config: ReviewConfig): DecorationSet {
  return Decoration.set(passagesOf(state).map(({fromB, toB}, rank) => {
    const line = state.doc.lineAt(changedPart(state, rank).to), gone = fromB === toB;
    return Decoration.widget({widget: new DecisionRow(rank, config, false), block: true, side: gone ? -0.5 : 1}).range(gone ? line.from : line.to);
  }), true);
}

const refocused = (update: ViewUpdate): boolean => update.docChanged || update.viewportChanged || update.geometryChanged || update.selectionSet
  || update.transactions.some((tr) => tr.effects.some((e) => e.is(setReviewFocus)));

/** Rang du passage sous la souris, par son texte ou par l'ancien ; -1 ailleurs. */
function passageUnder(view: EditorView, target: EventTarget | null): number {
  const block = target instanceof Element ? target.closest(".cm-line, .cm-deletedChunk") : null;
  if (!block || !view.contentDOM.contains(block)) return -1;
  const passages = passagesOf(view.state), at = view.posAtDOM(block), rank = firstPassageAfter(passages, at), passage = passages[rank];
  return passage && passage.fromB <= at && (at < passage.toB || passage.fromB === passage.toB) ? rank : -1;
}

const rowsIn = (view: EditorView): HTMLElement[] => [...view.contentDOM.querySelectorAll<HTMLElement>(".atelier-review-pill[data-passage]")];

// Le passage courant change souvent pendant une sélection, et les numéros de
// ligne à chaque Entrée : les écrire sur les seules rangées à l'écran évite de
// refaire toutes les décorations du document.
const activeRow = ViewPlugin.fromClass(class {
  declare view: EditorView;
  declare measure: MeasureRequest<Array<{row: HTMLElement; current: boolean; pointed: boolean; where: string}>>;
  under: EventTarget | null = null;

  constructor(view: EditorView) {
    this.view = view;
    this.measure = {
      read: ({state}) => {
        const current = currentPassage(state), pointed = passageUnder(view, this.under), {length} = passagesOf(state);
        return rowsIn(view).flatMap((row) => {
          const rank = Number(row.dataset.passage);
          return rank < length ? [{row, current: rank === current, pointed: rank === pointed, where: describe(state, rank)}] : [];
        });
      },
      write: (rows) => {
        for (const {row, current, pointed, where} of rows) {
          row.classList.toggle("is-current", current);
          row.classList.toggle("is-pointed", pointed);
          const label = `Décision sur ce passage, ${where}`, shown = row.querySelector(".atelier-review-where");
          if (row.getAttribute("aria-label") !== label) row.setAttribute("aria-label", label);
          if (shown && shown.textContent !== where) shown.textContent = where;
        }
      },
    };
    // Pas les `eventHandlers` de CodeMirror : l'ancien texte est un widget, et ce
    // qui s'y passe ne leur arrive pas.
    view.contentDOM.addEventListener("mouseover", this.point);
    view.contentDOM.addEventListener("mouseleave", this.point);
    view.requestMeasure(this.measure);
  }
  update(update: ViewUpdate): void { if (refocused(update)) this.view.requestMeasure(this.measure); }
  point = (event: MouseEvent): void => {
    this.under = event.type === "mouseover" ? event.target : null;
    this.view.requestMeasure(this.measure);
  };
  destroy(): void {
    this.view.contentDOM.removeEventListener("mouseover", this.point);
    this.view.contentDOM.removeEventListener("mouseleave", this.point);
  }
});

const currentLine = Decoration.line({class: "atelier-current-passage"});

/** Les lignes à l'écran du passage courant : ses mots neufs y sont plus foncés,
 *  comme sur la page du PDF. */
function currentLines({state, viewport}: EditorView): DecorationSet {
  const passage = passagesOf(state)[currentPassage(state)], lines = [];
  if (!passage || passage.fromB === passage.toB) return Decoration.none;
  const to = Math.min(passage.toB, viewport.to);
  for (let at = Math.max(passage.fromB, viewport.from); at < to;) {
    const line = state.doc.lineAt(at);
    lines.push(currentLine.range(line.from));
    at = line.to + 1;
  }
  return Decoration.set(lines);
}
const darkerWords = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = currentLines(view); }
  update(update: ViewUpdate): void { if (refocused(update)) this.decorations = currentLines(update.view); }
}, {decorations: (plugin) => plugin.decorations});

/** Le passage courant est celui qu'on a sous les yeux : quand il sort de
 *  l'écran, le plus proche de ce qu'on lit prend sa place. Le compteur et les
 *  raccourcis partent ainsi de là où l'on est ; ils restaient au premier
 *  passage, « 1 / 63 » jusqu'au bout du chapitre. */
function followScreen(onCurrent: (rank: number) => void): Extension {
  return ViewPlugin.fromClass(class {
    declare view: EditorView;
    declare look: MeasureRequest<number>;
    told = "";
    gone = false;

    constructor(view: EditorView) {
      this.view = view;
      // Le choix se fait une fois la page posée : une navigation désigne son
      // passage avant de l'avoir amené à l'écran.
      this.look = {read: () => this.wanted(), write: () => queueMicrotask(() => this.follow())};
      view.scrollDOM.addEventListener("scroll", this.check, {passive: true});
      this.check();
    }
    check = (): void => { this.view.requestMeasure(this.look); };
    wanted(): number {
      const {view} = this, at = currentPassage(view.state);
      return at < 0 || isOnScreen(view, at) ? at : nearestPassage(view);
    }
    follow(): void {
      if (this.gone) return;
      const {view} = this;
      let at = this.wanted();
      if (at !== currentPassage(view.state)) {
        measureNow(view);
        at = this.wanted();
        const focus = focusOn(view.state, at);
        if (focus && at !== currentPassage(view.state)) view.dispatch({effects: setReviewFocus.of(focus)});
      }
      const told = [at, passagesOf(view.state).length, stepPassage(view, at, -1), stepPassage(view, at, 1)].join();
      if (told === this.told) return;
      this.told = told;
      onCurrent(at);
    }
    update(update: ViewUpdate): void { if (refocused(update)) this.check(); }
    destroy(): void {
      this.gone = true;
      this.view.scrollDOM.removeEventListener("scroll", this.check);
    }
  });
}

function bracketMarkers(view: EditorView): RectangleMarker[] {
  const passages = passagesOf(view.state);
  if (!passages.length) return [];
  const current = currentPassage(view.state);
  const scroll = view.scrollDOM.getBoundingClientRect();
  const base = {left: scroll.left - view.scrollDOM.scrollLeft, top: scroll.top - view.scrollDOM.scrollTop};
  const contentLeft = view.contentDOM.getBoundingClientRect().left - base.left;
  const deletedByOffset = new Map<number, HTMLElement>();
  for (const widget of view.contentDOM.querySelectorAll<HTMLElement>(".cm-deletedChunk")) {
    const offset = view.posAtDOM(widget);
    if (!deletedByOffset.has(offset)) deletedByOffset.set(offset, widget);
  }
  const rows = new Map(rowsIn(view).map((row) => [Number(row.dataset.passage), row]));
  const markers: RectangleMarker[] = [];
  for (let rank = firstPassageAfter(passages, view.viewport.from); rank < passages.length; rank++) {
    const passage = passages[rank];
    if (passage.fromB > view.viewport.to) break;
    const ext = changedPart(view.state, rank);
    const a = view.coordsAtPos(ext.from, 1);
    const b = view.coordsAtPos(ext.to, -1);
    if (!a || !b) continue;
    let top = a.top, bottom = Math.max(a.bottom, b.bottom);
    // Une suppression en bloc s'affiche au-dessus, dans le widget de la
    // ligne effacée : le trait commence en haut de ce widget.
    const widget = deletedByOffset.get(passage.fromB);
    if (widget) top = Math.min(top, widget.getBoundingClientRect().top);
    const row = rows.get(rank);
    if (row) bottom = Math.max(bottom, row.getBoundingClientRect().bottom);
    const cls = "atelier-review-bracket" + (rank === current ? " is-current" : "");
    markers.push(new RectangleMarker(cls, contentLeft - 9, top - base.top, 2, bottom - top));
  }
  return markers;
}

/** Les rangées et les traits d'un fichier qui n'est pas un .tex. */
function codeReview(config: ReviewConfig): Extension {
  // Décoration en BLOC (rangée sous le passage) : CodeMirror l'exige depuis
  // un champ d'état, jamais depuis un plugin de vue.
  const rows = StateField.define<DecorationSet>({
    create: (state) => decisionRows(state, config),
    update: (deco, tr) => tr.docChanged || tr.reconfigured ? decisionRows(tr.state, config) : deco,
    provide: (f) => EditorView.decorations.from(f),
  });
  return [rows, layer({above: false, class: "atelier-review-brackets", update: refocused, markers: bracketMarkers})];
}

/** `tex` : la revue du document pose elle-même ses rangées. */
export function reviewAnchored(config: ReviewConfig, tex: boolean): Extension {
  return [reviewFocus, tex ? darkerWords : codeReview(config), activeRow, config.onCurrent ? followScreen(config.onCurrent) : [],
    EditorView.editorAttributes.of({class: "atelier-review-anchored"})];
}

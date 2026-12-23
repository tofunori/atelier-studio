type MeasureRequest<T> = {read(view: EditorView): T; write(value: T, view: EditorView): void};
interface ReviewConfig { readOnly?: boolean; onLatest?: () => void; decide(kind: string, chunk: Chunk): {kind: string; current: string; text: string; base: string}; onDecision(decision: {kind: string; current: string; text: string; base: string}): unknown; onCurrent?: (at: number) => void; }
import {EditorState, StateEffect, StateEffectType, StateField} from "@codemirror/state";
import {Decoration, EditorView, WidgetType, ViewPlugin, layer, RectangleMarker, type ViewUpdate} from "@codemirror/view";
import {Chunk} from "@codemirror/merge";
import {measureNow} from "./held_place.ts";
import {changedPart, firstPassageAfter, isOnScreen, nearestPassage, passagesOf, stepPassage} from "./review_place.ts";

// Revue « ancrée au passage » (variante F2, 2026-09-10) : la décision est
// posée SUR le changement qu'elle gouverne, pas dans une carte ni une barre.
//  - une rangée « Refuser · Accepter » (l. 173–175 en infobulle) juste
//    après le dernier caractère du changement COURANT ;
//  - un trait gris à gauche, sur les rangées VISUELLES de chaque changement
//    (calculé d'après les coordonnées, donc exact au milieu d'un paragraphe
//    LaTeX, qui n'est qu'une ligne source repliée) ; plus marqué sur le courant.
// Rien de réservé dans le texte, rien dans la barre du haut.

export const setReviewFocus = StateEffect.define<number | null>();

const reviewFocus = StateField.define({
  create: () => null,
  update(value, tr) {
    // Un clic ou une sélection de l'utilisateur reprend la main : le passage
    // courant redevient celui sous le curseur (Thierry 2026-09-11 — en
    // défilant, la rangée restait sur le passage de ‹ ›, hors écran).
    if (tr.isUserEvent("select")) value = null;
    for (const e of tr.effects) if (e.is(setReviewFocus)) value = e.value;
    return value == null ? null : tr.changes.mapPos(value);
  },
});

/** Offset (fromB) du passage courant — pour les raccourcis ⌥↩ / ⌥⌫. */
export function currentReviewOffset(state: EditorState) {
  const chunk = currentChunk(state);
  return chunk ? chunk.fromB : null;
}

/** Rang du passage courant ; -1 sans passage. */
function currentIndex(state: EditorState): number {
  const chunks = passagesOf(state), at = state.field(reviewFocus, false);
  const pos = at == null ? state.selection.main.head : Math.max(0, Math.min(state.doc.length, at));
  return Math.min(chunks.length - 1, firstPassageAfter(chunks, pos));
}

function currentChunk(state: EditorState): Chunk | null {
  return passagesOf(state)[currentIndex(state)] || null;
}

function chunkKey(chunk: Chunk) {
  return `${chunk.fromB}:${chunk.toB}`;
}

function svg(d: string) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p.setAttribute("d", d); s.append(p);
  return s;
}

function describe(state, chunk: Chunk) {
  const doc = state.doc;
  const ext = changedPart(state, chunk);
  const first = doc.lineAt(ext.from).number;
  const last = doc.lineAt(Math.max(ext.from, ext.to - 1)).number;
  const where = first === last ? `l. ${first}` : `l. ${first}–${last}`;
  if (chunk.fromB === chunk.toB) return `${where} · suppression`;
  const lines = last - first + 1;
  // Pas de décompte des fragments : le diff de mots en produit plus que de
  // retouches réelles, et un nombre qui ne correspond à rien de visible
  // trouble plus qu'il n'aide (Thierry 2026-09-10).
  return lines > 1 ? `${where} · ${lines} lignes` : where;
}

class PillWidget extends WidgetType {
  declare chunk: Chunk;
  declare label: string;
  declare config: ReviewConfig;

  constructor(chunk: Chunk, label: string, config) { super(); this.chunk = chunk; this.label = label; this.config = config; }
  eq(other) {
    // Une sélection conserve les mêmes objets et peut réutiliser le DOM. Après
    // une édition/reconfiguration, recréer les boutons afin que leurs actions
    // ne gardent jamais un ancien chunk ou un ancien callback en fermeture.
    return other.chunk === this.chunk && other.config === this.config && other.label === this.label;
  }
  ignoreEvent() { return true; }
  toDOM(view) {
    const root = document.createElement("div");
    root.className = "atelier-review-pill" + (this.config.readOnly ? " is-readonly" : "");
    root.dataset.reviewChunk = chunkKey(this.chunk);
    root.setAttribute("role", "toolbar"); root.setAttribute("aria-label", "Décision sur ce passage, " + this.label);
    const button = (cls: string, d: string, text: string, title: string, onClick, withText = false, keys = "") => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "atelier-review-act " + cls; b.title = title; b.setAttribute("aria-label", text);
      if (d) b.append(svg(d));
      // Diff unifié (maquette A, 2026-10-18) : « Refuser » / « Accepter » en
      // toutes lettres, raccourci affiché sur le passage courant seulement.
      if (withText) { const t = document.createElement("span"); t.textContent = text; b.append(t); }
      if (keys) { const k = document.createElement("kbd"); k.textContent = window.__atelierKeys?.(keys) ?? keys; b.append(k); }
      b.onmousedown = e => e.preventDefault();
      b.onclick = e => { e.preventDefault(); e.stopPropagation(); onClick(); };
      return b;
    };
    const chunk = this.chunk;
    if (this.config.readOnly) {
      const where = document.createElement("span"); where.className = "atelier-review-where"; where.textContent = this.label;
      root.append(where);
      const hint = document.createElement("span"); hint.className = "atelier-review-hint"; hint.textContent = "Lecture seule";
      root.append(hint);
      if (this.config.onLatest) root.append(button("latest", null, "Dernière intervention ›", "Aller à la dernière intervention pour décider (⌥→)", () => this.config.onLatest(), true));
      return root;
    }
    root.append(
      button("drop", "M6 6l12 12M18 6L6 18", "Refuser", "Refuser ce passage (⌥⌫)", () => this.config.onDecision(this.config.decide("reject", chunk)), true, "⌥⌫"),
      button("keep", "M5 12l5 5L20 7", "Accepter", "Accepter ce passage (⌥↩)", () => this.config.onDecision(this.config.decide("accept", chunk)), true, "⌥↩"),
    );
    return root;
  }
}

function pillDecorations(state: EditorState, config) {
  const chunks = passagesOf(state);
  if (!chunks.length) return Decoration.none;
  // Une rangée SOUS chaque passage (la courante en accent) : on décide là où
  // l'on est, sans avoir à ramener le passage courant à l'écran (Thierry
  // 2026-09-11). Rangée à part entière sous la dernière ligne changée : une
  // pilule inline au milieu d'une phrase se fondait dans le texte.
  // Un texte retiré n'a plus de ligne à lui : la rangée vient juste après
  // l'ancienne version, et ne coupe pas le paragraphe qui suit.
  const ranges = chunks.map(chunk => {
    const line = state.doc.lineAt(changedPart(state, chunk).to), gone = chunk.fromB === chunk.toB;
    return Decoration.widget({widget: new PillWidget(chunk, describe(state, chunk), config), block: true, side: gone ? -0.5 : 1}).range(gone ? line.from : line.to);
  });
  return Decoration.set(ranges, true);
}

// Le passage courant change souvent pendant une sélection. Mettre à jour sa
// classe sur les seules pilules rendues évite de reconstruire la collection de
// décorations (et ses libellés) pour tous les changements du document.
const activePill = ViewPlugin.fromClass(class {
  declare view: EditorView;
  declare measure: MeasureRequest<{active: Chunk | null; pills: HTMLElement[]}>;

  constructor(view) {
    this.view = view;
    this.measure = {
      read: () => ({
        active: currentChunk(this.view.state),
        pills: [...this.view.contentDOM.querySelectorAll<HTMLElement>(".atelier-review-pill[data-review-chunk]")],
      }),
      write: ({active, pills}) => {
        const activeKey = active ? chunkKey(active) : "";
        for (const pill of pills) pill.classList.toggle("is-current", pill.dataset.reviewChunk === activeKey);
      },
    };
    view.requestMeasure(this.measure);
  }
  update(update) {
    if (update.docChanged || update.viewportChanged || update.geometryChanged || update.selectionSet
      || update.transactions.some((tr) => tr.effects.some((e) => e.is(setReviewFocus))))
      this.view.requestMeasure(this.measure);
  }
});

/** Le passage courant est celui qu'on a sous les yeux : quand il sort de
 *  l'écran, le plus proche de ce qu'on lit prend sa place. Le compteur et les
 *  raccourcis partent ainsi de là où l'on est ; ils restaient au premier
 *  passage, « 1 / 63 » jusqu'au bout du chapitre. */
function followScreen(onCurrent: (at: number) => void) {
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
      const {view} = this, at = currentIndex(view.state), chunk = passagesOf(view.state)[at];
      return !chunk || isOnScreen(view, chunk) ? at : nearestPassage(view);
    }
    follow(): void {
      if (this.gone) return;
      const {view} = this;
      let at = this.wanted();
      if (at !== currentIndex(view.state)) {
        measureNow(view);
        at = this.wanted();
        const chunk = passagesOf(view.state)[at];
        if (chunk && at !== currentIndex(view.state)) view.dispatch({effects: setReviewFocus.of(chunk.fromB)});
      }
      const told = [at, passagesOf(view.state).length, stepPassage(view, at, -1), stepPassage(view, at, 1)].join();
      if (told === this.told) return;
      this.told = told;
      onCurrent(at);
    }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged || update.geometryChanged || update.selectionSet
        || update.transactions.some((tr) => tr.effects.some((e) => e.is(setReviewFocus)))) this.check();
    }
    destroy(): void {
      this.gone = true;
      this.view.scrollDOM.removeEventListener("scroll", this.check);
    }
  });
}

function bracketMarkers(view: EditorView) {
  const chunks = passagesOf(view.state);
  if (!chunks.length) return [];
  const current = currentChunk(view.state);
  const scroll = view.scrollDOM.getBoundingClientRect();
  const base = {left: scroll.left - view.scrollDOM.scrollLeft, top: scroll.top - view.scrollDOM.scrollTop};
  const contentLeft = view.contentDOM.getBoundingClientRect().left - base.left;
  const deletedByOffset = new Map();
  for (const widget of view.contentDOM.querySelectorAll<HTMLElement>(".cm-deletedChunk")) {
    const offset = view.posAtDOM(widget);
    if (!deletedByOffset.has(offset)) deletedByOffset.set(offset, widget);
  }
  const pillsByChunk = new Map([...view.contentDOM.querySelectorAll<HTMLElement>(".atelier-review-pill[data-review-chunk]")]
    .map(pill => [pill.dataset.reviewChunk, pill]));
  const markers = [];
  const first = firstPassageAfter(chunks, view.viewport.from);
  for (let i = first; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (chunk.fromB > view.viewport.to) break;
    const ext = changedPart(view.state, chunk);
    const a = view.coordsAtPos(ext.from, 1);
    const b = view.coordsAtPos(ext.to, -1);
    if (!a || !b) continue;
    let top = a.top, bottom = Math.max(a.bottom, b.bottom);
    // Une suppression en bloc s'affiche au-dessus, dans le widget de la
    // ligne effacée : le trait commence en haut de ce widget.
    const widget = deletedByOffset.get(chunk.fromB);
    if (widget) top = Math.min(top, widget.getBoundingClientRect().top);
    const row = pillsByChunk.get(chunkKey(chunk));
    if (row) bottom = Math.max(bottom, row.getBoundingClientRect().bottom);
    const cls = "atelier-review-bracket" + (chunk === current ? " is-current" : "");
    markers.push(new RectangleMarker(cls, contentLeft - 9, top - base.top, 2, bottom - top));
  }
  return markers;
}

/** Extensions de la revue ancrée. `config` : {onDecision, decide(kind, chunk),
 * readOnly, onLatest, onCurrent}. Sans `onDecision`, la pilule passe en lecture
 * seule. */
export function reviewAnchored(config) {
  // Décoration en BLOC (rangée sous le passage) : CodeMirror l'exige depuis
  // un champ d'état, jamais depuis un plugin de vue.
  const pills = StateField.define({
    create: state => pillDecorations(state, config),
    update(deco, tr) {
      if (tr.docChanged || tr.reconfigured) return pillDecorations(tr.state, config);
      return deco;
    },
    provide: f => EditorView.decorations.from(f),
  });
  const brackets = layer({
    above: false,
    class: "atelier-review-brackets",
    update: update => update.docChanged || update.viewportChanged || update.geometryChanged || update.selectionSet
      || update.transactions.some(tr => tr.effects.some(e => e.is(setReviewFocus))),
    markers: view => bracketMarkers(view),
  });
  return [reviewFocus, pills, activePill, brackets, config.onCurrent ? followScreen(config.onCurrent) : [],
    EditorView.editorAttributes.of({class: "atelier-review-anchored"})];
}

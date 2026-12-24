/** La carte des changements, au bord droit d'un .tex : une marque par passage, un
 *  trait par section. Un clic sur une marque y va.
 *
 *  Posée sur l'éditeur, à côté de sa barre de défilement, elle ne prend la souris
 *  que sur ses marques. Une marque est à la hauteur où la barre serait pour montrer
 *  son passage. */
import type {Extension} from "@codemirror/state";
import {EditorView, ViewPlugin, type ViewUpdate} from "@codemirror/view";
import {sectionsIn, texPassageBox, texReview, type TexReview} from "./tex_review.ts";
import type {Section} from "./latex_sections.ts";

interface Mark { kind: "changed" | "removed" | "moved" | "section"; at: number; rank: number }

/** Une marque se vise à la souris ; au milieu d'une foule, elle s'affine. */
const TALL = 6, THIN = 2;
/** Des titres plus serrés que cela ne diraient plus rien : seuls les plus hauts restent. */
const BETWEEN_SECTIONS = 24;

function chosenSections(sections: readonly Section[], most: number): readonly Section[] {
  const ranks = [...new Set(sections.map(({rank}) => rank))].sort((a, b) => a - b);
  let kept: readonly Section[] = [];
  for (const deepest of ranks) {
    const more = sections.filter(({rank}) => rank <= deepest);
    if (more.length > most) break;
    kept = more;
  }
  return kept;
}

/** Où tombe chaque marque, du haut (0) au bas (1) du document. */
function marksOf(view: EditorView, review: TexReview, height: number): Mark[] {
  const full = view.scrollDOM.scrollHeight, top = view.contentDOM.getBoundingClientRect().top;
  const share = (screen: number): number => Math.max(0, Math.min(1, (screen - top) / full));
  const placeOf = (position: number): number => share(view.documentTop + view.lineBlockAt(position).top * view.scaleY);
  const marks: Mark[] = chosenSections(sectionsIn(view.state), height / BETWEEN_SECTIONS).map(({from}) => ({kind: "section", at: placeOf(from), rank: -1}));
  review.passages.forEach(({kind, origin}, rank) => {
    const box = texPassageBox(view, review, rank), at = share((box.top + box.bottom) / 2);
    if (kind === "moved") marks.push({kind, at: placeOf(origin!), rank}, {kind, at, rank});
    else marks.push({kind: kind === "removed" ? kind : "changed", at, rank});
  });
  return marks;
}

class ReviewMap {
  declare readonly view: EditorView;
  declare readonly dom: HTMLElement;
  /** Ce qui est dessiné : une marque récrite pendant l'appui perdrait son clic. */
  declare drawn: string[];

  constructor(view: EditorView) {
    this.view = view;
    this.drawn = [];
    this.dom = document.createElement("div");
    this.dom.className = "atelier-review-map";
    this.dom.setAttribute("aria-hidden", "true");
    // L'éditeur garde le clavier, et la page sa sélection.
    this.dom.addEventListener("mousedown", (event) => event.preventDefault());
    this.dom.addEventListener("click", ({target}) => {
      const {rank} = (target as HTMLElement).dataset;
      if (rank) view.state.field(texReview, false)?.setup.config?.go?.(Number(rank));
    });
    this.dom.addEventListener("wheel", ({deltaX, deltaY}) => view.scrollDOM.scrollBy(deltaX, deltaY), {passive: true});
    view.dom.append(this.dom);
    this.schedule();
  }

  update({geometryChanged, startState, state}: ViewUpdate): void {
    if (geometryChanged || startState.field(texReview, false) !== state.field(texReview, false)) this.schedule();
  }

  schedule(): void {
    this.view.requestMeasure({key: this, read: (view) => this.read(view), write: (marks) => this.draw(marks)});
  }

  read(view: EditorView): string[] {
    const review = view.state.field(texReview, false), height = view.scrollDOM.clientHeight;
    if (!review || !height) return this.drawn;
    const marks = marksOf(view, review, height), tall = Math.max(THIN, Math.min(TALL, Math.floor(height / (3 * marks.length))));
    return marks.map(({kind, at, rank}) => {
      const size = kind === "section" ? 1 : tall;
      return `${kind} ${rank} ${Math.round(Math.max(0, Math.min(height - size, at * height - (kind === "section" ? 0 : size / 2))))} ${size}`;
    });
  }

  draw(marks: string[]): void {
    marks.forEach((mark, index) => {
      if (mark === this.drawn[index]) return;
      const [kind, rank, top, size] = mark.split(" "), node = (this.dom.children[index] ?? this.dom.appendChild(document.createElement("i"))) as HTMLElement;
      node.className = `is-${kind}`;
      if (rank === "-1") delete node.dataset.rank;
      else node.dataset.rank = rank;
      node.style.cssText = `top:${top}px;height:${size}px`;
    });
    while (this.dom.children.length > marks.length) this.dom.lastElementChild!.remove();
    this.drawn = marks;
  }

  destroy(): void { this.dom.remove(); }
}

export const reviewMap: Extension = ViewPlugin.fromClass(ReviewMap);

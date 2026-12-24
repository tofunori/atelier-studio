/** La rangée « Refuser · Accepter » d'un passage, celle des .tex comme celle du
 *  code. Elle ne connaît que le rang de son passage : ce qu'on tape au-dessus ne
 *  la refait pas, et ses boutons ne perdent pas leur clic. */
import {WidgetType} from "@codemirror/view";
import type {TextChange} from "../../studio/core/text_diff.ts";

export interface ReviewDecision {
  kind: string;
  /** Le texte ouvert, puis ce qu'il devient, et l'ancien ajusté. */
  current: string;
  text: string;
  base: string;
  /** Le passage décidé. */
  range?: TextChange;
  /** Toutes ses places, dans un .tex : un paragraphe déplacé en a deux. */
  places?: readonly TextChange[];
}

export interface ReviewConfig {
  /** Prend ou refuse le passage de ce rang ; null quand il n'est plus là. */
  decide(kind: "accept" | "reject", rank: number): ReviewDecision | null;
  /** Sans elle, la revue se lit seulement. */
  onDecision: ((decision: ReviewDecision) => unknown) | null;
  onLatest?: (() => void) | null;
  onCurrent?: ((at: number) => void) | null;
  /** Montre le passage de ce rang. */
  go?: ((rank: number) => void) | null;
}

const SVG = "http://www.w3.org/2000/svg";
export function strokeIcon(path: string): SVGSVGElement {
  const icon = document.createElementNS(SVG, "svg"), line = document.createElementNS(SVG, "path");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("aria-hidden", "true");
  line.setAttribute("d", path);
  icon.append(line);
  return icon;
}

function element(tag: string, className: string, text = ""): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

/** Ce que dit une étiquette de la revue : un signe, quelques mots, un titre. */
export interface TagText { icon: string; words: string; title?: string }

export function reviewTag({icon, words, title}: TagText): HTMLElement {
  const tag = element("span", "atelier-review-tag");
  tag.append(strokeIcon(icon), element("span", "atelier-review-words", words));
  if (title) tag.append(element("span", "atelier-review-title", title));
  return tag;
}

export const sameTag = (a: TagText | null, b: TagText | null): boolean =>
  a === b || (!!a && !!b && a.icon === b.icon && a.words === b.words && a.title === b.title);

/** Le widget qui répond aujourd'hui pour cette rangée à l'écran. */
const live = new WeakMap<HTMLElement, DecisionRow>();

export class DecisionRow extends WidgetType {
  declare readonly rank: number;
  declare readonly config: ReviewConfig;
  /** Posée sur la ligne vide qui suit le passage, ou à elle seule une rangée. */
  declare readonly seated: boolean;
  declare readonly tag: TagText | null;

  constructor(rank: number, config: ReviewConfig, seated: boolean, tag: TagText | null = null) {
    super();
    this.rank = rank;
    this.config = config;
    this.seated = seated;
    this.tag = tag;
  }

  eq(other: DecisionRow): boolean {
    return other.rank === this.rank && other.config === this.config && other.seated === this.seated && sameTag(other.tag, this.tag);
  }

  get estimatedHeight(): number { return 32; }
  ignoreEvent(): boolean { return true; }

  toDOM(): HTMLElement {
    const root = element(this.seated ? "span" : "div", this.seated ? "atelier-review-seat" : "atelier-review-row");
    if (this.tag) root.append(reviewTag(this.tag));
    const pill = element("div", "atelier-review-pill");
    pill.setAttribute("role", "toolbar");
    if (this.config.onDecision) {
      pill.append(
        this.button(root, "drop", "Refuser", {path: "M6 6l12 12M18 6L6 18", keys: "⌥⌫", title: "Refuser ce passage (⌥⌫)"}, (row) => row.choose("reject")),
        this.button(root, "keep", "Accepter", {path: "M5 12l5 5L20 7", keys: "⌥↩", title: "Accepter ce passage (⌥↩)"}, (row) => row.choose("accept")),
      );
    } else {
      pill.classList.add("is-readonly");
      pill.append(element("span", "atelier-review-where"), element("span", "atelier-review-hint", "Lecture seule"));
      if (this.config.onLatest)
        pill.append(this.button(root, "latest", "Dernière intervention ›", {title: "Aller à la dernière intervention pour décider (⌥→)"}, (row) => row.config.onLatest?.()));
    }
    root.append(pill);
    this.answer(root, pill);
    return root;
  }

  /** La même rangée, pour un passage qui a changé de rang ou une revue relue. */
  updateDOM(root: HTMLElement, _view: unknown, from: DecisionRow): boolean {
    if (from.seated !== this.seated || !from.config.onDecision !== !this.config.onDecision || !from.config.onLatest !== !this.config.onLatest || !sameTag(from.tag, this.tag))
      return false;
    const pill = root.querySelector<HTMLElement>(".atelier-review-pill");
    if (!pill) return false;
    this.answer(root, pill);
    return true;
  }

  private answer(root: HTMLElement, pill: HTMLElement): void {
    live.set(root, this);
    pill.dataset.passage = String(this.rank);
  }

  private choose(kind: "accept" | "reject"): void {
    const decision = this.config.decide(kind, this.rank);
    if (decision) void this.config.onDecision?.(decision);
  }

  private button(root: HTMLElement, name: string, text: string, {path = "", keys = "", title}: {path?: string; keys?: string; title: string},
    act: (row: DecisionRow) => void): HTMLElement {
    const button = element("button", `atelier-review-act ${name}`);
    button.setAttribute("type", "button");
    button.title = title;
    button.setAttribute("aria-label", text);
    if (path) button.append(strokeIcon(path));
    button.append(element("span", "", text));
    // Le raccourci ne s'affiche que sur le passage courant.
    if (keys) button.append(element("kbd", "", window.__atelierKeys?.(keys) ?? keys));
    button.onmousedown = (event) => event.preventDefault();
    button.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      act(live.get(root)!);
    };
    return button;
  }
}

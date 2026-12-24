/** La liste des passages, au-dessus de la barre de revue.
 *
 *  Un passage par ligne, rangé par section. Un clic sur une ligne y va et la
 *  liste reste ouverte ; une section s'accepte d'un geste. Ce que chaque ligne
 *  dit se lit dans `cm6/review_outline.ts`. */

/** Des mots retirés, des mots écrits, ou le texte autour. */
export interface ReviewRun { kind: "old" | "new" | "text"; text: string }
export interface ReviewRow { rank: number; runs: readonly ReviewRun[]; label: string }
/** Sans titre : le document n'a pas de sections. */
export interface ReviewGroup { number: string; title: string; rows: readonly ReviewRow[] }

export interface ReviewListOptions {
  /** « Agent · 6 passages » : il ouvre et ferme la liste, posée au-dessus de sa barre. */
  button: HTMLButtonElement;
  bar: HTMLElement;
  /** La même réponse tant que rien n'a changé : la liste ne se refait pas. */
  groups(): readonly ReviewGroup[];
  current(): number;
  go(rank: number): void;
  step(by: -1 | 1): void;
  accept(ranks: readonly number[]): void;
  /** Rend le clavier au texte : au curseur, ou dans le passage courant. */
  focusText(inside: boolean): void;
  /** Elle prend plus ou moins de place. */
  onResize(): void;
}

export interface ReviewList {
  /** Place prise au-dessus de la barre ; 0 quand la liste est fermée. */
  height(): number;
  show(on: boolean): void;
  /** Un passage tranché, un autre devenu courant. */
  refresh(): void;
  /** Une touche, liste ouverte : vrai quand elle l'a prise. */
  key(event: KeyboardEvent): boolean;
}

const GAP = 8;
/** Le toast « Annuler », au coin du volet. */
const CORNER = 88;
/** Trancher un passage, ou l'annuler, ne la ferme pas ; cliquer dans le texte, si. */
const REVIEW = ".atelier-review-pill,.atelier-review-map,.dv-undo-toast";
const SVG = "http://www.w3.org/2000/svg";

export function createReviewList({button, bar, groups, current, go, step, accept, focusText, onResize}: ReviewListOptions): ReviewList {
  const doc = button.ownerDocument, view = doc.defaultView!;
  const list = doc.createElement("div"), rows = new Map<number, HTMLButtonElement>();
  let open = false, shown: readonly ReviewGroup[] | null = null, marked: HTMLButtonElement | null = null;
  list.className = "dv-review-list";
  list.id = "reviewList";
  list.tabIndex = -1;
  list.setAttribute("role", "dialog");
  list.setAttribute("aria-label", "Passages de la revue");
  list.hidden = true;
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-controls", list.id);
  button.setAttribute("aria-expanded", "false");
  button.title = "Liste des passages";

  const element = <Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className: string, text = ""): HTMLElementTagNameMap[Tag] => {
    const node = doc.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const control = (className: string, act: () => void): HTMLButtonElement => {
    const node = element("button", className);
    node.type = "button";
    node.onclick = act;
    return node;
  };
  const tick = (): SVGSVGElement => {
    const icon = doc.createElementNS(SVG, "svg"), path = doc.createElementNS(SVG, "path");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    path.setAttribute("d", "m20 6-11 11-5-5");
    icon.append(path);
    return icon;
  };

  function draw(all: readonly ReviewGroup[]): void {
    const held = list.contains(doc.activeElement), {scrollTop} = list;
    shown = all;
    marked = null;
    rows.clear();
    list.replaceChildren(...all.map(({number, title, rows: passages}) => {
      const group = element("section", "rl-group");
      if (title || number) {
        const head = element("header", "rl-head"), take = control("rl-accept", () => accept(passages.map(({rank}) => rank)));
        take.append(tick(), "Accepter la section");
        head.append(element("b", "rl-title", `${number} ${title}`.trim()), element("span", "rl-count", String(passages.length)), take);
        group.append(head);
      }
      group.append(...passages.map(({rank, runs, label}) => {
        const row = control("rl-row", () => go(rank)), words = element("span", "rl-words");
        words.append(...runs.map(({kind, text}) => (kind === "text" ? doc.createTextNode(text) : element("span", kind === "old" ? "rl-old" : "rl-new", text))));
        row.append(words, element("span", "rl-label", label));
        rows.set(rank, row);
        return row;
      }));
      return group;
    }));
    list.scrollTop = scrollTop;
    if (held) list.focus({preventScroll: true});
  }

  /** Le passage courant, sur sa ligne et dans la vue. */
  function mark(): void {
    const row = rows.get(current()) ?? null;
    if (row === marked) return;
    const held = !!marked && marked === doc.activeElement;
    marked?.removeAttribute("aria-current");
    marked?.parentElement?.classList.remove("is-current");
    marked = row;
    if (!row) return;
    row.setAttribute("aria-current", "true");
    row.parentElement!.classList.add("is-current");
    if (held) row.focus({preventScroll: true});
    const {top, bottom} = row.getBoundingClientRect(), frame = list.getBoundingClientRect();
    if (top < frame.top + 32) list.scrollTop -= frame.top + 32 - top;
    else if (bottom > frame.bottom - 4) list.scrollTop += bottom - frame.bottom + 4;
  }

  /** Dans un volet étroit elle prend toute la largeur : « Annuler » passe au-dessus. */
  function makeRoom(): void {
    const host = list.parentElement!, narrow = open && host.clientWidth < list.offsetWidth + 2 * CORNER;
    host.style.setProperty("--review-list", narrow ? `${list.offsetHeight + GAP}px` : "0px");
    onResize();
  }

  function refresh(): void {
    if (!open) return;
    if (bar.hidden) { show(false); return; }
    const all = groups();
    if (all !== shown) { draw(all); makeRoom(); }
    mark();
  }
  const outside = ({target}: Event): void => {
    const node = target as Element;
    if (!list.contains(node) && !bar.contains(node) && !node.closest?.(REVIEW)) show(false);
  };
  function show(on: boolean): void {
    if (on === open) return;
    const held = list.contains(doc.activeElement);
    open = on;
    list.hidden = !on;
    button.setAttribute("aria-expanded", String(on));
    if (on) {
      const host = bar.parentElement!;
      if (list.parentElement !== host) host.append(list);
      list.style.bottom = `${host.clientHeight - bar.offsetTop + GAP}px`;
      refresh();
      view.addEventListener("pointerdown", outside, true);
      list.focus({preventScroll: true});
    } else {
      makeRoom();
      view.removeEventListener("pointerdown", outside, true);
      if (held) focusText(false);
    }
  }
  button.onclick = () => show(!open);

  return {
    height: () => (open ? list.offsetHeight + GAP : 0),
    show, refresh,
    key(event) {
      if (!open) return false;
      if (event.key === "Escape") { show(false); return true; }
      // Le bouton « Annuler » s'en va avec le clavier : la liste ouverte le reprend.
      const elsewhere = doc.activeElement !== doc.body && !list.contains(doc.activeElement);
      if (elsewhere || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return false;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { step(event.key === "ArrowDown" ? 1 : -1); return true; }
      if (event.key !== "Enter" || doc.activeElement?.classList.contains("rl-accept")) return false;
      // Entrée : on y est, le clavier revient au texte.
      const [rank] = [...rows].find(([, row]) => row === doc.activeElement) ?? [current()];
      go(rank);
      focusText(true);
      show(false);
      return true;
    },
  };
}

/** La fiche sous le bouton de l'aller-retour Word : une phrase, un choix ou un
 *  compte rendu, avec un geste par rangée. Il n'y en a jamais deux. Elle
 *  s'efface d'un clic ailleurs ou avec Échap ; toute seule, si elle ne propose
 *  rien. */

/** Une rangée ; sans `run`, elle se lit seulement. */
export interface CardRow {
  label: string;
  /** Dessous, plus petit. */
  hint?: string;
  /** Un filet la sépare de celles d'avant. */
  apart?: boolean;
  /** La fiche reste ouverte après le geste. */
  stays?: boolean;
  run?(): void;
}

/** Une ligne de ce que la fiche dit. */
export interface CardLine {
  text: string;
  /** Ce dont la fiche parle. */
  title?: boolean;
  /** Un fichier nommé au bout de la ligne, et un geste sur lui. */
  file?: string;
  act?: CardRow;
}

export interface CardContent {
  /** Rien à dire : c'est un menu. */
  says?: readonly CardLine[];
  /** Des rangées sous leur titre, qui défilent s'il y en a beaucoup. */
  list?: {title: string; rows: readonly CardRow[]};
  rows?: readonly CardRow[];
  /** Son nom pour un lecteur d'écran ; sans lui, sa première ligne. */
  label?: string;
  /** Une nouvelle, pas une question : le curseur reste où il est. */
  news?: boolean;
}

export interface StepCard {
  /** Remplace la fiche ouverte. Sans `under`, elle est sous le bouton, ou sous
   *  « … » quand il ne se voit pas. */
  open(content: CardContent, under?: HTMLElement | null): void;
  close(): void;
  /** Un choix ou un compte rendu est ouvert sous le bouton : le recliquer le
   *  referme. */
  asks(): boolean;
}

const READING_TIME = 6000;

export function createStepCard(doc: Document, win: Window, button: HTMLElement | null): StepCard {
  let card: HTMLElement | null = null;
  let anchor: HTMLElement | null = null;
  let timer = 0;

  function close(): void {
    if (!card) return;
    win.clearTimeout(timer);
    const held = card.contains(doc.activeElement);
    card.remove();
    card = null;
    anchor?.removeAttribute("aria-expanded");
    if (held) anchor?.focus({preventScroll: true});
  }

  const element = (tag: string, className = "", text = ""): HTMLElement => {
    const made = doc.createElement(tag);
    if (className) made.className = className;
    made.textContent = text;
    return made;
  };
  function gesture({label, hint, stays, run}: CardRow, className: string, role = ""): HTMLElement {
    const row = element(run ? "button" : "div", className, label);
    if (role) row.setAttribute("role", role);
    if (hint) row.append(element("small", "", hint));
    if (run) {
      (row as HTMLButtonElement).type = "button";
      row.addEventListener("click", () => { if (!stays) close(); run(); });
    }
    return row;
  }

  function open({says = [], list, rows = [], label, news}: CardContent, under?: HTMLElement | null): void {
    close();
    anchor = under || [button, doc.getElementById("moreBtn")].find(place => place?.offsetParent) || null;
    const menu = !says.length && !list;
    card = element("div", "tb-say menu");
    card.setAttribute("role", menu ? "menu" : news ? "status" : "dialog");
    card.setAttribute("aria-label", label || says[0]?.text || "");
    for (const {text, title, file, act} of says) {
      const line = element("p", title ? "tb-title" : "", text);
      if (file) line.append(" ", element("span", "tb-file", file));
      if (act) line.append(" ", gesture(act, "tb-link"));
      card.append(line);
    }
    if (list) {
      const box = element("div", "tb-list");
      box.append(...list.rows.map(row => gesture(row, "tb-row")));
      card.append(element("p", "tb-head", list.title), box);
      if (rows.length) card.append(element("hr"));
    }
    for (const row of rows) {
      if (row.apart) card.append(element("hr"));
      card.append(gesture(row, "tb-row", menu ? "menuitem" : ""));
    }
    card.addEventListener("keydown", walk);
    doc.body.append(card);
    place();
    if (!news) anchor?.setAttribute("aria-expanded", "true");
    if (news && !rows.length) timer = win.setTimeout(close, READING_TIME);
    // Le clavier entre dans la fiche, sauf s'il est reparti dans le texte.
    const at = doc.activeElement;
    if (menu || !news && (!at || at === doc.body || at === anchor)) card.querySelector<HTMLElement>(":scope > button")?.focus({preventScroll: true});
  }

  /** Sous son ancre, bord droit sur bord droit, sans sortir de la fenêtre. */
  function place(): void {
    if (!card) return;
    const box = anchor?.getBoundingClientRect();
    const right = Math.min(box?.right || 0, doc.documentElement.clientWidth - 8);
    card.style.top = `${Math.round((box?.bottom || 0) + 4)}px`;
    card.style.left = `${Math.round(Math.max(8, right - card.offsetWidth))}px`;
  }

  function walk(event: KeyboardEvent): void {
    const stops = [...card?.querySelectorAll("button") || []];
    const at = stops.indexOf(doc.activeElement as HTMLButtonElement);
    const to = {ArrowDown: (at + 1) % stops.length, ArrowUp: (at + stops.length - 1) % stops.length, Home: 0, End: stops.length - 1}[event.key];
    if (to !== undefined) {
      event.preventDefault();
      stops[to]?.focus();
    } else if (event.key === "Tab" && card?.getAttribute("role") === "menu") {
      close();
    }
  }

  const asks = (): boolean => anchor !== null && anchor === button && card !== null && card.getAttribute("role") !== "status";
  doc.addEventListener("pointerdown", event => {
    const at = event.target as Node | null;
    if (!card?.contains(at) && !(asks() && button?.contains(at))) close();
  });
  doc.addEventListener("keydown", event => { if (event.key === "Escape") close(); });
  win.addEventListener("resize", place);

  return {open, close, asks};
}

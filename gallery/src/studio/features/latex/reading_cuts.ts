/** Ce que l'agent a retiré (mode Lecture).
 *
 *  Un texte retiré n'est plus dans la page : une barre dans la marge de son
 *  paragraphe le dit. Un clic le déplie, barré, à sa place dans la phrase ; un
 *  second le replie.
 *
 *  Une seule barre par paragraphe, pour tout ce qu'il a perdu : elles tombaient
 *  l'une sur l'autre, et seule celle du dessus se cliquait. Et ce qui n'a pas
 *  changé reste où il est, déplié ou non, d'une écriture à l'autre : tout
 *  retirer pour tout reposer faisait clignoter la marge et refermait ce qu'on
 *  était en train de lire. */
export interface Removed {
  /** Sa place dans le .tex d'aujourd'hui. */
  readonly at: number;
  readonly text: string;
}

export interface ReadingCuts {
  /** Les seuls textes retirés à montrer, par paragraphe. */
  show(removed: ReadonlyMap<HTMLElement, readonly Removed[]>): void;
}

interface Cut {bar: HTMLElement; removed: readonly Removed[]; open: HTMLElement[]}

export function createReadingCuts({document: doc, pointOf, stayOn}: {
  document: Document;
  /** Où se lit ce point du .tex ; `null` si la page montre encore l'ancien texte. */
  pointOf(at: number): Range | null;
  /** Ce bloc change de hauteur sous la main : il garde sa place à l'écran. */
  stayOn(block: HTMLElement): void;
}): ReadingCuts {
  const cuts = new Map<HTMLElement, Cut>();

  const toggle = (block: HTMLElement, cut: Cut): void => {
    const opening = !cut.open.length;
    stayOn(block);
    for (const body of cut.open.splice(0)) body.remove();
    if (opening) for (const {at, text} of cut.removed) {
      const body = doc.createElement("del"), point = pointOf(at);
      body.className = "tr-cut-text";
      body.textContent = `${text} `;
      if (point && block.contains(point.startContainer)) point.insertNode(body);
      else block.insertBefore(body, (cut.open[cut.open.length - 1] ?? cut.bar).nextSibling);
      cut.open.push(body);
    }
    say(cut);
  };
  const say = ({bar, open}: Cut): void => {
    bar.classList.toggle("open", open.length > 0);
    bar.setAttribute("aria-expanded", String(open.length > 0));
    bar.title = open.length ? "Replier le texte supprimé" : "Afficher le texte supprimé";
  };
  const add = (block: HTMLElement, removed: readonly Removed[]): Cut => {
    const bar = doc.createElement("span"), cut: Cut = {bar, removed, open: []};
    bar.className = "tr-cut";
    bar.setAttribute("role", "button");
    bar.tabIndex = 0;
    bar.setAttribute("aria-label", `Texte supprimé : ${removed.map(({text}) => text).join(" · ")}`);
    say(cut);
    bar.addEventListener("click", (event) => { event.stopPropagation(); toggle(block, cut); });
    bar.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      toggle(block, cut);
    });
    block.insertBefore(bar, block.firstChild);
    return cut;
  };

  return {
    show(removed) {
      for (const [block, cut] of cuts) {
        const next = removed.get(block);
        // Un paragraphe réécrit a perdu sa barre avec son ancien texte.
        if (next && cut.bar.parentNode === block && next.length === cut.removed.length && next.every(({text}, rank) => text === cut.removed[rank]!.text)) {
          cut.removed = next;
          continue;
        }
        cut.bar.remove();
        for (const body of cut.open) body.remove();
        cuts.delete(block);
      }
      for (const [block, list] of removed) if (!cuts.has(block)) cuts.set(block, add(block, list));
    },
  };
}

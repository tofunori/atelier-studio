/** Les citations et les renvois sous la souris : la clé se souligne et sa fiche
 *  s'ouvre à côté ; ⌘ clic (Ctrl clic ailleurs) va à ce qu'elle désigne. Une clé
 *  se lit dans la source, ou sur la pastille de l'éditeur visuel.
 *
 *  Ce que la clé désigne et ce que montre la fiche viennent de la page
 *  (`StudioLinks`) ; ici, seulement la souris et la place. */
import {EditorSelection, type EditorState, type Extension, Prec, StateEffect, StateField} from "@codemirror/state";
import {closeHoverTooltips, EditorView, hoverTooltip, keymap, layer, RectangleMarker, type Tooltip, tooltips, ViewPlugin} from "@codemirror/view";
import type {StudioLinks, TextSpan} from "../../studio/core/editor_contract.ts";
import {isAtFault} from "./compile_faults.ts";

/** La souris s'est posée : en deçà, elle ne fait que passer. */
const REST = 350;
/** Le texte lu autour de la souris pour y trouver une commande entière. */
const BEFORE = 2400, AFTER = 400;
/** Une souris qui tremble pendant que la fiche se prépare ne la fait pas refaire. */
const FRESH = 2000;
/** La fiche ne touche pas les bords de la fenêtre. */
const MARGIN = 16;

const onMac = !/Linux|Win/i.test(globalThis.navigator?.platform ?? "");
const isHeld = (event: MouseEvent | KeyboardEvent): boolean => (onMac ? event.metaKey : event.ctrlKey);

/** Un trait par ligne de l'écran : une longue clé se coupe au bord de la page. */
function underlines(view: EditorView, {from, to}: TextSpan): RectangleMarker[] {
  const lines: RectangleMarker[] = [];
  for (let at = from; at < to;) {
    const end = Math.min(to, Math.max(at + 1, view.moveToLineBoundary(EditorSelection.cursor(at, 1), true).head));
    lines.push(...RectangleMarker.forRange(view, "cm-link", EditorSelection.range(at, end)));
    at = end;
  }
  return lines;
}

/** Une clé sous la souris. */
interface Hovered {
  readonly link: TextSpan;
  /** Sa commande est une pastille : ce qu'elle remplace, et l'élément de la clé. */
  readonly chip?: TextSpan & {readonly key: Element};
}
type LinkTooltip = Tooltip & Pick<Hovered, "chip">;

export function linkHover(getLinks: () => StudioLinks | null): Extension {
  const linkAt = (state: EditorState, position: number, side: number): TextSpan | null => {
    const start = Math.max(0, position - BEFORE), found = getLinks()?.at(state.sliceDoc(start, position + AFTER), position - start, side);
    return found ? {...found, from: found.from + start, to: found.to + start} : null;
  };
  const linkInChip = (view: EditorView, chip: HTMLElement, target: Element): Hovered | null => {
    const keys = chip.querySelectorAll<HTMLElement>("[data-key]"), key = target.closest<HTMLElement>("[data-key]") ?? (keys.length === 1 ? keys[0]! : null);
    if (!key || !view.contentDOM.contains(chip)) return null;
    const from = view.posAtDOM(chip), to = from + Number(chip.dataset.length), command = view.state.sliceDoc(from, to), name = key.dataset.key!;
    for (let at = command.indexOf(name); at >= 0; at = command.indexOf(name, at + 1)) {
      const link = linkAt(view.state, from + at, 1);
      if (link?.from === from + at && link.to === link.from + name.length) return {link, chip: {from, to, key}};
    }
    return null;
  };
  const linkUnder = (view: EditorView, {clientX: x, clientY: y, target}: MouseEvent): Hovered | null => {
    const under = target as Element | null, chip = under?.closest?.<HTMLElement>(".cm-vis-chip");
    if (chip) return linkInChip(view, chip, under!);
    const position = view.posAtCoords({x, y}), box = position === null ? null : view.coordsAtPos(position);
    if (!box || y < box.top || y > box.bottom) return null;
    const link = linkAt(view.state, position!, x < box.left ? -1 : 1);
    return link && {link};
  };

  let pointer: MouseEvent | null = null;
  let prepared: {link: TextSpan; state: EditorState["doc"]; at: number; card: Promise<HTMLElement | null>} | null = null;
  const cardOf = (view: EditorView, link: TextSpan): Promise<HTMLElement | null> => {
    const now = performance.now();
    if (!prepared || prepared.link.from !== link.from || prepared.state !== view.state.doc || now - prepared.at > FRESH) {
      prepared = {link, state: view.state.doc, at: now, card: getLinks()?.preview(link) ?? Promise.resolve(null)};
    }
    return prepared.card;
  };
  const hover = hoverTooltip(async (view): Promise<LinkTooltip | null> => {
    // Pas pendant qu'on sélectionne ou qu'on tire quelque chose.
    const under = pointer && !pointer.buttons ? linkUnder(view, pointer) : null;
    if (!under) return null;
    const {link, chip} = under, {from, to} = view.state.selection.main;
    // La clé qu'on est en train d'écrire a déjà sa liste de suggestions.
    if (view.hasFocus && from <= link.to && to >= link.from) return null;
    // Une clé que la compilation n'a pas trouvée : sa faute le dit, et propose la bonne.
    if (!chip && isAtFault(view.state, link)) return null;
    const dom = await cardOf(view, link), over = chip ?? link;
    // La souris a pu quitter le texte pendant que la fiche se préparait.
    return dom && pointer && {pos: over.from, end: over.to, chip, above: false,
      create: () => ({dom, offset: {x: 0, y: 4}, ...chip && {getCoords: () => chip.key.getBoundingClientRect()}})};
  }, {hideOnChange: true, hoverTime: REST});
  const close = (view: EditorView): boolean => {
    if (!view.state.field(hover.active).length) return false;
    view.dispatch({effects: closeHoverTooltips});
    return true;
  };

  const setReady = StateEffect.define<Hovered | null>();
  /** La clé que ⌘ clic suivrait. */
  const readyLink = StateField.define<Hovered | null>({
    create: () => null,
    update: (link, transaction) => transaction.effects.reduce<Hovered | null>((last, effect) => effect.is(setReady) ? effect.value : last, transaction.docChanged ? null : link),
    provide: (field) => EditorView.editorAttributes.compute([field], (state) => state.field(field) ? {class: "cm-link-ready"} : {class: ""}),
  });
  const makeReady = (view: EditorView, under: Hovered | null): void => {
    if (view.state.field(readyLink)?.link.from !== under?.link.from) view.dispatch({effects: setReady.of(under)});
  };
  // La touche se tient aussi quand le clavier est ailleurs dans la page.
  const heldKey = ViewPlugin.define((view) => {
    const page = view.dom.ownerDocument, onKey = (event: KeyboardEvent): void => {
      if (event.key === "Meta" || event.key === "Control") makeReady(view, pointer && isHeld(event) ? linkUnder(view, pointer) : null);
    };
    page.addEventListener("keydown", onKey);
    page.addEventListener("keyup", onKey);
    return {destroy() { page.removeEventListener("keydown", onKey); page.removeEventListener("keyup", onKey); }};
  });

  return [
    hover, readyLink, heldKey,
    // WebKit finit toujours en `absolute` (CodeMirror y prend une fiche déjà placée pour
    // une fiche décalée) : l'être d'emblée montre aux essais ce que montre l'app.
    tooltips({position: "absolute", tooltipSpace: ({dom: {ownerDocument: {documentElement: page}}}) =>
      ({left: MARGIN, top: MARGIN, right: page.clientWidth - MARGIN, bottom: page.clientHeight - MARGIN})}),
    // La clé est soulignée par-dessus le texte, sans le refaire : WebKit ne dit pas que la
    // souris s'en va quand l'élément qu'elle touchait n'est plus là, et la fiche resterait.
    layer({
      above: true, class: "cm-links",
      update: ({startState, state}) => startState.field(hover.active) !== state.field(hover.active) || startState.field(readyLink) !== state.field(readyLink),
      markers(view) {
        const held = view.state.field(readyLink), [card] = view.state.field(hover.active) as readonly LinkTooltip[];
        const over = held ?? (card && {link: {from: card.pos, to: card.end ?? card.pos}, chip: card.chip});
        return over && !over.chip ? underlines(view, over.link) : [];
      },
    }),
    Prec.highest(keymap.of([{key: "Escape", run: close}])),
    Prec.high(EditorView.domEventHandlers({
      mousedown(event, view) {
        const under = event.button === 0 && isHeld(event) && !event.shiftKey && !event.altKey ? linkUnder(view, event) : null;
        if (!under) return false;
        view.dispatch({effects: [closeHoverTooltips, setReady.of(null)]});
        view.focus();
        getLinks()?.open(under.link);
        return true;
      },
    })),
    EditorView.domEventObservers({
      mousemove(event, view) {
        pointer = event;
        makeReady(view, isHeld(event) ? linkUnder(view, event) : null);
        // D'une clé à l'autre de la même pastille : la fiche est celle de l'autre.
        const [card] = view.state.field(hover.active) as readonly LinkTooltip[], key = card?.chip && (event.target as Element).closest("[data-key]");
        if (key && key !== card.chip!.key) close(view);
      },
      mouseleave(_event, view) { pointer = null; makeReady(view, null); },
      // On clique pour écrire ou pour choisir des mots : la fiche ne reste pas dessus.
      pointerdown(_event, view) { close(view); },
      scroll(_event, view) { close(view); },
    }),
  ];
}

// Le menu du lecteur, partout le même : il naît sous son bouton (ou au
// pointeur), se parcourt aux flèches, et se ferme d'Échap, d'un clic ailleurs
// ou en changeant de fenêtre. Un seul est ouvert à la fois.
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfMenu = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfMenuApi);
function createAtelierPdfMenuApi(){
  type Box = {left: number; top: number; right: number; bottom: number};
  type Row = {
    label: string;
    run(): unknown;
    /** Tracé d'une icône de 24 (lucide), ou un élément tout fait (pastille d'une couleur). */
    icon?: string | Element;
    /** Raccourci, écrit comme sur le Mac ; il se traduit ailleurs. */
    keys?: string;
    /** Infobulle : la touche, quand le menu ne l'écrit pas. */
    tip?: string;
    /** Compte ou précision, en atténué. */
    note?: string;
    /** Coché ou non. Absent : la rangée est une simple action. */
    on?: boolean;
    danger?: boolean;
    disabled?: boolean;
    /** Un filet la sépare de ce qui précède. */
    sep?: boolean;
    /** Le menu reste ouvert et se redessine : un réglage qu'on essaie. */
    stay?: boolean;
  };
  /** Une rangée, un titre de groupe, ou un morceau à part (les papiers). Ce que le
   *  morceau porte dans un `[data-across]` se parcourt de gauche à droite. */
  type Part = Row | {title: string} | {part: Element};
  type Options = {
    /** Nom du menu pour un lecteur d'écran. */
    label: string;
    width?: number;
    /** Bord du bouton sur lequel le menu s'aligne. */
    side?: "left" | "right";
    closed?(): void;
  };
  type Open = {element: HTMLElement; close(back?: boolean): void; redraw(): void};

  const EDGE = 8, GAP = 4;
  const CHECK = '<svg class="ck" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

  /** Sous l'ancre s'il y a la place, sinon du côté qui en a le plus ; jamais hors de la fenêtre. */
  function spot(anchor: Box, menu: {width: number; height: number}, view: {width: number; height: number}, side: "left" | "right" = "left"){
    const below = view.height - EDGE - anchor.bottom - GAP, above = anchor.top - GAP - EDGE;
    const down = menu.height <= below || below >= above, room = Math.max(0, down ? below : above), height = Math.min(menu.height, room);
    const left = side === "right" ? anchor.right - menu.width : anchor.left;
    return {
      left: Math.round(Math.max(EDGE, Math.min(left, view.width - EDGE - menu.width))),
      top: Math.round(down ? anchor.bottom + GAP : anchor.top - GAP - height),
      room: Math.floor(room),
    };
  }

  let current: (Open & {anchor: unknown}) | null = null;

  function rowOf(row: Row, run: () => void){
    const button = document.createElement("button");
    button.type = "button"; button.className = "mi" + (row.danger ? " danger" : "");
    button.setAttribute("role", row.on === undefined ? "menuitem" : "menuitemcheckbox");
    if (row.on !== undefined) button.setAttribute("aria-checked", String(row.on));
    button.disabled = !!row.disabled; button.tabIndex = -1;
    if (row.tip) button.title = row.tip;
    if (typeof row.icon === "string") button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + row.icon + "</svg>";
    else if (row.icon) button.append(row.icon);
    const name = document.createElement("span"); name.className = "mi-name"; name.textContent = row.label; button.append(name);
    if (row.note) { const note = document.createElement("span"); note.className = "mi-note"; note.textContent = row.note; button.append(note); }
    if (row.keys) { const keys = document.createElement("kbd"); keys.textContent = globalThis.__atelierKeys?.(row.keys) || row.keys; button.append(keys); }
    if (row.on) button.insertAdjacentHTML("beforeend", CHECK);
    button.onclick = event => { event.stopPropagation(); run(); };
    return button;
  }

  /** Ouvre le menu d'un bouton, ou au pointeur. Le même bouton, pressé de nouveau, le ferme. */
  function open(anchor: HTMLElement | {x: number; y: number}, parts: readonly Part[] | (() => readonly Part[]), options: Options): Open | null {
    const again = current?.anchor === anchor;
    current?.close(false);
    if (again) return null;
    const button = anchor instanceof HTMLElement ? anchor : null;
    const menu = document.createElement("div");
    menu.className = "pdf-menu"; menu.tabIndex = -1;
    menu.setAttribute("role", "menu"); menu.setAttribute("aria-label", options.label);
    if (options.width) menu.style.width = options.width + "px";
    const rows = () => [...menu.querySelectorAll<HTMLElement>('button:not(:disabled), [role="menuitemradio"]:not(:disabled)')];

    function draw(){
      const at = rows().indexOf(document.activeElement as HTMLElement), list = typeof parts === "function" ? parts() : parts;
      menu.replaceChildren(...list.flatMap(part => {
        if ("title" in part) { const title = document.createElement("div"); title.className = "mi-title"; title.textContent = part.title; return [title]; }
        if ("part" in part) return [part.part];
        const row = rowOf(part, () => { if (!part.stay) close(); part.run(); if (part.stay) draw(); });
        if (!part.sep) return [row];
        const line = document.createElement("div"); line.className = "mi-line"; line.setAttribute("role", "separator");
        return [line, row];
      }));
      if (at >= 0) rows()[at]?.focus({preventScroll: true});
    }
    function place(){
      menu.style.maxHeight = "";
      const box = button ? button.getBoundingClientRect() : {left: (anchor as {x: number}).x, right: (anchor as {x: number}).x, top: (anchor as {y: number}).y, bottom: (anchor as {y: number}).y};
      const at = spot(box, {width: menu.offsetWidth, height: menu.offsetHeight}, {width: document.documentElement.clientWidth, height: innerHeight}, options.side);
      menu.style.left = at.left + "px"; menu.style.top = at.top + "px"; menu.style.maxHeight = at.room + "px";
    }
    const inside = (event: Event) => menu.contains(event.target as Node) || !!button?.contains(event.target as Node);
    const away = (event: Event) => { if (!inside(event)) close(false); };
    const gone = () => close(false);
    function keys(event: KeyboardEvent){
      const here = document.activeElement as HTMLElement, group = here?.closest<HTMLElement>("[data-across]"), all = rows();
      const side = {ArrowRight: 1, ArrowLeft: -1}[event.key];
      if (side && group && menu.contains(group)) {
        const beside = all.filter(row => group.contains(row));
        beside[(beside.indexOf(here) + side + beside.length) % beside.length].focus({preventScroll: false});
        event.preventDefault(); event.stopImmediatePropagation();
        return;
      }
      // un groupe posé en travers (les papiers) est un seul arrêt : celui qui y est coché
      const list = all.filter(row => {
        const across = row.closest("[data-across]");
        if (!across || row === here) return true;
        const mates = all.filter(mate => across.contains(mate));
        return across !== group && row === (mates.find(mate => mate.getAttribute("aria-checked") === "true") || mates[0]);
      }), at = list.indexOf(here);
      const to = {ArrowDown: at + 1, ArrowUp: at < 0 ? list.length - 1 : at - 1, Home: 0, End: list.length - 1}[event.key];
      if (event.key === "Escape") close();
      else if (event.key === "Tab") { close(); return; }
      else if (to === undefined || !list.length) return;
      else list[(to + list.length) % list.length].focus({preventScroll: false});
      event.preventDefault(); event.stopImmediatePropagation();
    }
    /** `back` : le clavier revient au bouton (pas après un clic ailleurs). */
    function close(back = true){
      if (current !== self) return;
      current = null;
      document.removeEventListener("pointerdown", away, true); document.removeEventListener("keydown", keys, true);
      window.removeEventListener("blur", gone); window.removeEventListener("resize", gone);
      const held = menu.contains(document.activeElement);
      menu.remove(); button?.setAttribute("aria-expanded", "false");
      if (back && held) button?.focus({preventScroll: true, focusVisible: false} as FocusOptions);
      options.closed?.();
    }
    const self = {anchor, element: menu, close, redraw: draw};
    current = self;
    // un geste dans le menu ne regarde pas la page : le passage choisi, la fiche ouverte et le clavier restent où ils sont
    menu.addEventListener("mousedown", event => { if (!(event.target as Element).closest("input, select")) event.preventDefault(); });
    menu.addEventListener("contextmenu", event => event.preventDefault());
    for (const name of ["pointerdown", "mousedown", "mouseup", "click", "contextmenu"]) menu.addEventListener(name, event => event.stopPropagation());
    draw(); document.body.append(menu); place();
    if (button) { button.setAttribute("aria-haspopup", "menu"); button.setAttribute("aria-expanded", "true"); }
    document.addEventListener("pointerdown", away, true); document.addEventListener("keydown", keys, true);
    window.addEventListener("blur", gone); window.addEventListener("resize", gone);
    menu.focus({preventScroll: true});
    return self;
  }
  return {open, spot, close: () => current?.close(false), isOpen: () => !!current};
}
export type AtelierPdfMenuApi = ReturnType<typeof createAtelierPdfMenuApi>;

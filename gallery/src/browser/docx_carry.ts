// Porter un objet de la page Word à la souris : figure, image, tableau,
// équation, ou fichier venu d'ailleurs.
//
// Une vignette suit le pointeur, et un seul repère dit où l'objet se poserait,
// comme dans wordcraft : un trait entre deux blocs, un curseur épais dans une
// ligne. Rien ne se remet en page pendant le geste, sauf pour une image tenue
// dans le texte : les mots s'écartent et montrent sa place (docx_nest.ts).
// Près d'un bord, la page défile. Échap annule.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxCarry = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxCarryApi);

type Para = { cell?: [number, number, number]; story?: string };
/** Un bloc du texte : un paragraphe, ou un tableau du premier au dernier des siens. */
export type DocxBlock = { first: number; last: number; table?: boolean };
/** Où poser l'objet, dans les coordonnées de la page qui défile. */
export type DocxPlace = {
  x: number; y: number;
  /** Entre deux blocs, la longueur du trait ; dans une ligne, la hauteur du curseur. */
  w?: number; h?: number;
  /** Devant ce paragraphe, ou `after` lui ; ou dans son texte, à `off`. */
  to: number; after?: boolean; off?: number;
  /** Là où l'objet se trouve déjà. */
  noop?: boolean;
};
export type DocxLoad = {
  /** Ce qui suit le pointeur ; rien quand le système le dessine déjà. */
  ghost?: Node;
  /** Ce qui s'estompe là d'où il part. */
  from?: Element[];
  /** Un paragraphe du conteneur sous le pointeur, pour un objet qui en change :
   *  le texte, ou une cellule. Le même tant qu'on y reste. */
  home?: (x: number, y: number) => number;
  /** Les places entre deux blocs, relevées à chaque mise en page et à chaque conteneur. */
  places?: (home: number) => DocxPlace[];
  /** La place dans une ligne, sous le pointeur ; elle passe avant les autres. */
  spot?: (x: number, y: number) => DocxPlace | null;
  /** Dans le texte, les mots autour (docx_nest.ts) ; elle passe avant toutes. */
  nest?: import("./docx_nest").DocxNestHold;
  /** `copy` : lâché avec ⌘, Ctrl ou ⌥. */
  drop: (at: DocxPlace, copy: boolean) => void;
};
/** Un geste à la souris, du bouton enfoncé au bouton relevé. */
export type DocxGesture = {
  cursor: string;
  /** Pixels à parcourir avant qu'il commence. */
  slack?: number;
  /** La page défile quand il approche d'un bord. */
  scroll?: boolean;
  /** Il commence ; `false` y renonce. */
  start?: () => boolean | void;
  move: (e: MouseEvent) => void;
  /** Il finit ; `ok` : faux si on l'annule. */
  end: (ok: boolean, e: MouseEvent) => void;
  /** Relevé avant d'avoir commencé : un clic. */
  tap?: () => void;
};
export type DocxCarryHost = {
  scroller: HTMLElement;
  /** Numéro de la mise en page : quand il change, les places ont bougé. */
  pass: () => number;
  /** Un geste commence : ce qui flotte au-dessus de la page se retire. */
  begin: () => void;
};

function createDocxCarryApi() {
  "use strict";
  // ---- où un bloc peut aller
  const keyOf = (p: Para) => String(p.cell || "");
  /** Les blocs du texte, ou de la cellule, où se trouve directement le paragraphe `k`. */
  function blocksAround(P: readonly Para[], k: number): DocxBlock[] {
    const key = keyOf(P[k]), t = P[k].cell?.[0] ?? -1, story = P[k].story || "";
    // Les tableaux se comptent dans l'ordre du texte : un tableau logé dans
    // une cellule porte un plus grand numéro que le sien.
    const mine = (p?: Para) => !!p && (p.story || "") === story && (t < 0 || keyOf(p) === key || (!!p.cell && p.cell[0] > t));
    let a = k, b = k;
    while (mine(P[a - 1])) a--;
    while (mine(P[b + 1])) b++;
    // Une cellule finit par un paragraphe : ce qui le suit est à côté d'elle.
    while (t >= 0 && keyOf(P[b]) !== key) b--;
    const out: DocxBlock[] = [];
    for (let i = a; i <= b; i++) {
      if (keyOf(P[i]) === key) { out.push({ first: i, last: i }); continue; }
      let own = P[i].cell![0], last = i;
      for (let j = i + 1; j <= b && keyOf(P[j]) !== key; j++) if (P[j].cell![0] <= own) { own = P[j].cell![0]; last = j; }
      out.push({ first: i, last, table: true });
      i = last;
    }
    return out;
  }
  /** Un paragraphe posé à côté du tableau de `k`, dans le même conteneur que lui ; −1 s'il est seul. */
  function besideTable(P: readonly Para[], k: number): number {
    const t = P[k].cell![0], story = P[k].story || "";
    const mine = (p?: Para) => !!p && (p.story || "") === story;
    const inner = (p?: Para) => mine(p) && !!p!.cell && p!.cell[0] >= t;
    let i = k;
    while (inner(P[i])) i++;
    if (mine(P[i])) return i;
    for (i = k; mine(P[i]); i--) if (!P[i].cell) return i;
    return -1;
  }

  function mount(host: DocxCarryHost) {
    const { scroller } = host;
    const layer = document.createElement("div");
    layer.id = "carry";
    layer.innerHTML = '<div class="fg-bar"></div><div class="fg-cur"></div>';
    scroller.appendChild(layer);
    const [bar, cur] = Array.from(layer.children) as HTMLElement[];
    const ghost = document.createElement("div");
    ghost.className = "fg-ghost";
    ghost.setAttribute("aria-hidden", "true");
    // Le curseur du geste, sans rien recalculer dans la page.
    const veil = document.createElement("div");
    veil.className = "fg-veil";
    const tip = document.createElement("div");
    tip.className = "fg-tip";
    tip.setAttribute("role", "status");
    document.body.append(ghost, veil, tip);

    // ---- suivre la souris
    /** De combien la page défile, le pointeur à cette hauteur : près d'un bord seulement. */
    function pace(y: number): number {
      const o = scroller.getBoundingClientRect();
      const v = y < o.top + 56 ? (y - o.top - 56) / 4 : y > o.bottom - 56 ? (y - o.bottom + 56) / 4 : 0;
      return Math.max(-24, Math.min(24, Math.round(v)));
    }
    /** La fait défiler d'autant ; vrai si elle a bougé. */
    function edge(y: number): boolean {
      const was = scroller.scrollTop, v = pace(y);
      if (v) scroller.scrollTop += v;
      return scroller.scrollTop !== was;
    }
    let going: ((ok: boolean) => void) | null = null;
    /** Suit la souris depuis le bouton qui vient de s'enfoncer. */
    function follow(e: MouseEvent, g: DocxGesture): void {
      going?.(false);
      let on = false, last = e, raf = 0;
      const begin = () => {
        if (g.start?.() === false) { stop(false); return; }
        on = true;
        host.begin();
        veil.style.cursor = g.cursor;
        veil.classList.add("on");
        if (g.scroll) raf = requestAnimationFrame(tick);
      };
      const tick = () => { raf = requestAnimationFrame(tick); if (edge(last.clientY)) g.move(last); };
      const move = (m: MouseEvent) => {
        // Le bouton s'est relevé hors de la fenêtre.
        if (!m.buttons) { stop(false); return; }
        last = m;
        if (!on && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) >= (g.slack || 0)) begin();
        if (on) g.move(m);
      };
      const up = (u: MouseEvent) => { last = u; stop(true); };
      const key = (k: KeyboardEvent) => {
        if (!on || ["Shift", "Control", "Alt", "Meta"].includes(k.key)) return;
        k.preventDefault();
        k.stopPropagation();
        if (k.key === "Escape") stop(false);
      };
      const stop = (ok: boolean) => {
        removeEventListener("mousemove", move, true);
        removeEventListener("mouseup", up, true);
        removeEventListener("keydown", key, true);
        cancelAnimationFrame(raf);
        for (const el of [veil, tip]) el.classList.remove("on");
        going = null;
        if (on) g.end(ok, last); else if (ok) g.tap?.();
      };
      going = stop;
      addEventListener("mousemove", move, true);
      addEventListener("mouseup", up, true);
      addEventListener("keydown", key, true);
      if (!g.slack) begin();
    }
    /** Une mesure à côté du pointeur, jusqu'à la fin du geste. */
    function say(text: string, e: MouseEvent) {
      tip.textContent = text;
      tip.style.transform = `translate(${e.clientX + 14}px, ${e.clientY + 14}px)`;
      tip.classList.add("on");
    }

    // ---- porter
    let load: DocxLoad | null = null;
    let places: DocxPlace[] = [], pass = -1, home = -1, at: DocxPlace | null = null;
    let last = { x: 0, y: 0, free: false };
    /** Prend l'objet ; le pointeur est en (`x`, `y`). */
    function lift(what: DocxLoad, x: number, y: number) {
      put();
      load = what;
      pass = -1;
      ghost.replaceChildren(...(what.ghost ? [what.ghost] : []));
      ghost.classList.toggle("on", !!what.ghost);
      what.from?.forEach((el) => el.classList.add("fg-from"));
      document.body.classList.add("fig-drag");
      over(x, y);
    }
    /** La vignette suit le pointeur ; le repère va à la place la plus proche. `free` : ⌥ est tenue. */
    function over(x: number, y: number, free = false) {
      if (!load) return;
      last = { x, y, free };
      ghost.style.transform = `translate(${x + 12}px, ${y + 12}px)`;
      if (load.nest?.over(x, y, free, () => over(last.x, last.y, last.free))) {
        at = null;
        for (const el of [bar, cur]) el.classList.remove("on");
        return;
      }
      let best: DocxPlace | null = null, inside = 0;
      if (load.spot || load.home) {
        // Le voile laisse voir ce qu'il recouvre.
        veil.style.pointerEvents = "none";
        best = load.spot?.(x, y) || null;
        if (!best && load.home) inside = load.home(x, y);
        veil.style.pointerEvents = "";
      }
      if (!best && load.places) {
        if (pass !== host.pass() || home !== inside) { pass = host.pass(); home = inside; places = load.places(home); }
        const o = scroller.getBoundingClientRect(), px = x - o.left + scroller.scrollLeft, py = y - o.top + scroller.scrollTop;
        let near = Infinity;
        for (const s of places) {
          const d = Math.hypot(Math.max(0, s.x - px, px - s.x - (s.w || 0)), s.y - py);
          if (d < near) { near = d; best = s; }
        }
      }
      at = best && !best.noop ? best : null;
      const line = !!at && at.w !== undefined;
      bar.classList.toggle("on", line);
      cur.classList.toggle("on", !!at && !line);
      if (!at) return;
      const el = line ? bar : cur;
      el.style.transform = `translate(${Math.round(at.x - (line ? 0 : 1))}px, ${Math.round(at.y - (line ? 1 : 0))}px)`;
      if (line) el.style.width = `${Math.round(at.w!)}px`; else el.style.height = `${Math.round(at.h || 16)}px`;
    }
    let roll = 0;
    /** Porté par le système (un fichier) : le repère suit, et la page défile tant que le pointeur reste près d'un bord. */
    function hover(x: number, y: number, free = false) {
      over(x, y, free);
      cancelAnimationFrame(roll);
      roll = requestAnimationFrame(() => { if (load && edge(y)) hover(x, y, free); });
    }
    /** Lâche l'objet ; `ok` : là où dit le repère, ou là où le texte lui fait place. */
    function put(ok = false, copy = false) {
      const what = load, to = at;
      load = at = null;
      places = [];
      if (!what) return;
      what.from?.forEach((el) => el.classList.remove("fg-from"));
      for (const el of [ghost, bar, cur]) el.classList.remove("on");
      document.body.classList.remove("fig-drag");
      if (ok && !to && what.nest?.drop()) return;
      what.nest?.stop();
      if (ok && to) what.drop(to, copy);
    }
    /** Le bouton s'enfonce sur un objet : cinq pixels plus loin, on le porte ; sinon c'était un clic. */
    function grab(e: MouseEvent, make: () => DocxLoad | null, tap?: () => void) {
      follow(e, {
        cursor: "grabbing", slack: 5, scroll: true, tap,
        start: () => { const what = make(); if (!what) return false; lift(what, e.clientX, e.clientY); },
        move: (m) => over(m.clientX, m.clientY, m.altKey),
        end: (ok, m) => put(ok, m.metaKey || m.ctrlKey || m.altKey),
      });
    }

    return {
      layer, follow, say, grab, lift, over, hover, put,
      rolls: (y: number) => !!pace(y),
      /** Annule le geste en cours : la page change sous lui. */
      stop: () => { going?.(false); put(); },
      busy: () => !!going || !!load,
    };
  }

  return { mount, blocksAround, besideTable };
}
export type DocxCarryApi = ReturnType<typeof createDocxCarryApi>;
export type DocxCarry = ReturnType<DocxCarryApi["mount"]>;

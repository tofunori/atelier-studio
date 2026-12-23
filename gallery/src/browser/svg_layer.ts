/** Calque de retouches d'une figure SVG (`<figure>.edits.json`, v2).
 *
 * L'éditeur SVG écrit ses retouches dans la figure ET dans ce calque. Quand le
 * script refait la figure, le calque est tout ce qu'il en reste : ce module
 * nomme l'élément retouché de façon à le retrouver dans la figure refaite.
 *
 * matplotlib numérote ses groupes sur toute la figure (`text_21`,
 * `line2d_18`) : une graduation de plus décale tous les numéros suivants, et
 * `text_21` n'est plus le titre. Un élément se retrouve donc par ce qu'il est :
 *
 * - son libellé (« Année »), dans le même bloc de la figure (même graphique,
 *   même axe). matplotlib l'écrit en commentaire DANS le groupe, y compris
 *   quand le texte est dessiné en glyphes ;
 * - sans libellé (une courbe, un cadre), ou quand plusieurs éléments portent le
 *   même (« n = 5 »), sa place exacte : « 2e ligne sur 3 du 1er graphique ».
 *   Une ligne de plus dans le script, et la place ne dit plus rien de sûr.
 *
 * Ce qui n'est pas retrouvé avec certitude n'est jamais deviné. La retouche
 * reste dans le calque (`lost`), et l'éditeur le dit.
 *
 * Une figure enregistrée par l'éditeur porte la marque `data-atelier-retouches`
 * sur `<svg>` : ses retouches y sont déjà, et les numéros du calque sont les
 * siens. Une figure refaite par son script ne l'a pas.
 */
function installSvgLayerApi(root) {
  'use strict';

  const MARK = "data-atelier-retouches";
  const SECTIONS = ["transforms", "added", "removed", "styles", "texts"] as const;
  const SHAPES = "path,rect,circle,ellipse,line,polyline,polygon,text,tspan";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const XLINK_NS = "http://www.w3.org/1999/xlink";

  type Section = typeof SECTIONS[number];
  type Entry = {
    /** L'élément : son id, ou l'ancêtre qui en porte un, sa balise et son rang. */
    id?: string | null; anchor?: string | null; tag?: string; index?: number;
    /** Son libellé d'origine, sa place dans la figure du script, et combien
     *  d'éléments portent ce libellé (absent : lui seul). */
    text?: string | null; path?: string; twins?: number;
    /** La retouche. */
    delta?: string; props?: Record<string, string>; content?: string;
    x?: number; y?: number; style?: string; transform?: string;
    /** Sans élément dans la figure actuelle : gardée, réessayée à la suivante. */
    lost?: boolean;
  };
  type Layer = { version: 2 } & Record<Section, Entry[]>;
  /** Ce que l'arbre SVG ne dit pas de lui-même : styles posés, textes d'origine,
   *  suppressions, retouches sans élément. */
  type Book = { styles: Map<Element, Record<string, string>>; texts: Map<Element, string>; removed: Entry[]; lost: Layer };
  type Adopted = { applied: number; missing: Entry[]; undo(): void; redo(): void };

  const clean = (text: unknown): string => String(text ?? "").replace(/\s+/g, " ").trim();
  const isAdded = (el: Element): boolean => el.id.startsWith("added_text_");
  /** « text_21 » → « text ». Un id choisi dans le script (sans numéro) reste entier. */
  const kindOf = (id: string): string => id.replace(/_\d+$/, "");
  const blank = (): Layer => ({ version: 2, transforms: [], added: [], removed: [], styles: [], texts: [] });
  const holds = (list: Entry[], entry: Entry): boolean => list.some((other) => JSON.stringify(other) === JSON.stringify(entry));

  /** Calque lu sur le disque → v2 complet. v1 : une liste de déplacements, nue ou sous `edits`. */
  function normalize(raw): Layer {
    const layer = blank();
    const list = (value): Entry[] => Array.isArray(value) ? value.filter((entry) => entry && typeof entry === "object") : [];
    if (Array.isArray(raw)) layer.transforms = list(raw);
    else if (raw && Array.isArray(raw.edits)) layer.transforms = list(raw.edits);
    else if (raw) for (const section of SECTIONS) layer[section] = list(raw[section]);
    return layer;
  }

  function isEmpty(layer: Layer): boolean {
    return SECTIONS.every((section) => !layer[section].length);
  }

  function setAttr(el: Element, name: string, value: string | null): void {
    if (value === null) el.removeAttribute(name); else el.setAttribute(name, value);
  }

  /** Le commentaire qu'on rencontre en premier, blancs sautés. */
  function comment(node: ChildNode | null, next: (node: ChildNode) => ChildNode | null): string {
    while (node && node.nodeType === 3 && !clean(node.textContent)) node = next(node);
    return node && node.nodeType === 8 ? clean(node.textContent) : "";
  }
  const commentBefore = (el: Element): string => comment(el.previousSibling, (node) => node.previousSibling);

  /** Suit les retouches d'une figure ouverte. */
  function track(svg: SVGSVGElement) {
    let book: Book = { styles: new Map(), texts: new Map(), removed: [], lost: blank() };

    const allWithId = (id: string): Element[] => Array.from(svg.querySelectorAll('[id="' + id.replace(/["\\]/g, "\\$&") + '"]'));
    const withId = (scope: Element): Element[] => Array.from(scope.querySelectorAll("[id]"));
    function owner(el: Element): Element | null {
      const up = el.parentElement ? el.parentElement.closest("[id]") : null;
      return up && up !== svg && svg.contains(up) ? up : null;
    }

    // --- nommer un élément ---------------------------------------------------
    const wording = (text: Element): string => clean(book.texts.get(text) ?? text.textContent);
    /** Libellé d'origine : un texte corrigé dans l'éditeur garde celui du script. */
    function label(el: Element): string {
      if (el.matches("text,tspan")) return wording(el);
      const inside = comment(el.firstChild, (node) => node.nextSibling);
      if (inside) return inside;
      const texts = el.querySelectorAll("text");
      if (!texts.length) return commentBefore(el);
      return texts.length === 1 ? wording(texts[0]) : "";
    }
    /** « figure[1/1] axes[1/2] text[2/3] » : rang parmi les voisins de même
     *  sorte, ceux que l'éditeur a supprimés compris (le script les refera). */
    function place(el: Element): string {
      const up = owner(el), before = up ? place(up) + " " : "";
      const kind = kindOf(el.id), name = kind.replace(/\s+/g, "_");
      const peers = withId(up || svg).filter((peer) => kindOf(peer.id) === kind && owner(peer) === up && !isAdded(peer));
      const gone = book.removed
        .map((entry) => entry.id && entry.path && entry.path.startsWith(before) ? /^(\S+)\[(\d+)\/\d+\]$/.exec(entry.path.slice(before.length)) : null)
        .filter((step) => step && step[1] === name).map((step) => Number(step[2])).sort((a, b) => a - b);
      let rank = peers.indexOf(el) + 1;
      for (const other of gone) if (other <= rank) rank += 1;
      return before + name + "[" + rank + "/" + (peers.length + gone.length) + "]";
    }
    /** La place d'un élément sans id est celle de l'ancêtre qui en porte un. */
    const spot = (el: Element): string => { const holder = el.id ? el : owner(el); return holder ? place(holder) : ""; };
    const rankIn = (holder: Element, el: Element): number => Array.from(holder.querySelectorAll(el.localName)).indexOf(el);
    /** Éléments de même sorte et de même libellé. */
    function namesakes(text: string, id: string, tag: string): Element[] {
      const kin = id ? withId(svg).filter((el) => kindOf(el.id) === kindOf(id) && !isAdded(el))
        : Array.from(svg.querySelectorAll(tag)).filter((el) => !el.id);
      return kin.filter((el) => label(el) === text);
    }
    function ref(el: Element): Entry {
      const text = label(el) || null, twins = text ? namesakes(text, el.id, el.localName).length : 0;
      const name: Entry = { id: el.id || null, text, path: spot(el) };
      if (twins > 1) name.twins = twins;
      if (el.id) return name;
      const anchor = owner(el);
      return { ...name, anchor: anchor ? anchor.id : null, tag: el.localName, index: rankIn(anchor || svg, el) };
    }

    // --- le retrouver --------------------------------------------------------
    /** Par son numéro : la figure est celle que le calque décrit. */
    function byNumber(entry: Entry): Element | null {
      const id = entry.id || entry.anchor || "", same = id ? allWithId(id) : [svg];
      const holder = same.length < 2 ? same[0] : same.find((el) => place(el) === entry.path);   // figures assemblées : deux « text_5 »
      if (entry.id || !holder) return holder || null;
      return entry.tag ? holder.querySelectorAll(entry.tag)[entry.index ?? 0] || null : null;
    }
    /** Bloc d'une place : sans le dernier rang, et sans dire quelle graduation. */
    const block = (path: string): string => path.split(" ").slice(0, -1)
      .map((step) => /^[xyz]tick\[/.test(step) ? "tick" : step.replace(/\/\d+\]$/, "]")).join(" ");
    function byLabel(entry: Entry, text: string): Element | null {
      const same = namesakes(text, entry.id || "", entry.tag || "text");
      if (same.length === 1 && !entry.twins) return entry.path === undefined || block(spot(same[0])) === block(entry.path) ? same[0] : null;
      return same.find((el) => spot(el) === entry.path && (el.id || rankIn(owner(el) || svg, el) === entry.index)) || null;
    }
    function byPlace(entry: Entry): Element | null {
      const id = entry.id || entry.anchor || "", kind = kindOf(id);
      const holder = kind === id ? allWithId(id)[0] : withId(svg).find((el) => kindOf(el.id) === kind && place(el) === entry.path);
      return entry.id || !holder ? holder || null : holder.querySelectorAll(entry.tag || "text")[entry.index ?? 0] || null;
    }
    /** Dans une figure refaite. `strict` : supprimer ou réécrire ne se fait que
     *  sur le même libellé ; déplacer ou colorer suit aussi un titre d'axe reformulé. */
    function byNature(entry: Entry, strict: boolean, rewritten: Map<string, string>): Element | null {
      const text = clean(entry.text);
      if (entry.path === undefined) {                 // calque d'avant : le numéro, contrôlé par le libellé
        const el = byNumber(entry);
        if (el && (!text || label(el) === text || clean(el.textContent) === text)) return el;
        return text && !strict ? byLabel(entry, text) : null;
      }
      if (text) {
        const el = byLabel(entry, text) || (rewritten.has(text) ? byLabel(entry, rewritten.get(text)) : null);
        if (el || strict || !entry.path.endsWith("[1/1]") || /(^| )[xyz]tick\[/.test(entry.path)) return el;
      }
      return byPlace(entry);
    }

    // --- style ---------------------------------------------------------------
    /** Texte dessiné en glyphes : `<g id="text_3"><!-- Année --><g style="fill: …"><use/>…`.
     *  Sa couleur est sur ce groupe. Les glyphes, eux, servent à toute la figure. */
    function glyphRun(node: Element, inside: Element): Element | null {
      const run = node.closest("g");
      return run && run !== inside && !run.id && inside.contains(run) && commentBefore(run) ? run : null;
    }
    /** Formes à styler pour l'élément choisi. Un symbole de `<defs>` (point,
     *  graduation) n'en est que s'il porte lui-même la propriété et ne sert
     *  nulle part ailleurs : sinon toute la figure changerait avec lui. */
    function targets(el: Element, prop = ""): SVGElement[] {
      if (el.matches(SHAPES)) return prop.startsWith("font-") && !el.matches("text,tspan") ? [] : [el as SVGElement];
      const out = new Set<Element>();
      for (const node of Array.from(el.querySelectorAll<SVGElement>(SHAPES + ",use"))) {
        const text = node.matches("text,tspan");
        if (prop.startsWith("font-") && !text) continue;   // une police n'a de sens que sur du texte
        const run = text ? null : glyphRun(node, el);
        if (run) out.add(run);
        else if (!node.closest("defs")) out.add(node);
        else if (prop && prop !== "opacity" && node.id && (node.style.getPropertyValue(prop) || node.hasAttribute(prop))) {
          const users = Array.from(svg.querySelectorAll("use"))
            .filter((use) => (use.getAttribute("href") || use.getAttributeNS(XLINK_NS, "href")) === "#" + node.id);
          if (users.every((use) => el.contains(use))) out.add(node);
        }
      }
      return Array.from(out) as SVGElement[];
    }
    /** Retient un style posé sur `el` : il recouvre le même réglage de ses enfants. */
    function mark(el: Element, prop: string, value: string): void {
      for (const [other, props] of Array.from(book.styles)) {
        if (other === el || !el.contains(other) || !(prop in props)) continue;
        const { [prop]: _covered, ...rest } = props;
        if (Object.keys(rest).length) book.styles.set(other, rest); else book.styles.delete(other);
      }
      book.styles.set(el, { ...book.styles.get(el), [prop]: value });
    }
    /** La valeur telle que le navigateur la relit : « #f00 » et « rgb(255, 0, 0) » sont la même couleur. */
    function readBack(prop: string, value: string): string {
      const probe = svg.ownerDocument.createElementNS(SVG_NS, "g");
      probe.style.setProperty(prop, value);
      return probe.style.getPropertyValue(prop);
    }

    // --- le calque -----------------------------------------------------------
    /** Prend en charge les retouches d'un calque.
     *
     * `settled` : la figure les porte déjà, il n'y a qu'à les reconnaître pour
     * que le prochain enregistrement les garde. Sinon elles sont remises sur la
     * figure ; `undo` et `redo` les retirent et les reposent d'un bloc, et
     * `missing` liste celles dont l'élément n'est pas retrouvé. */
    function adopt(raw, settled: boolean): Adopted {
      const layer = normalize(raw), missing: Entry[] = [];
      const steps: Array<{ redo(): void; undo(): void }> = [];
      let applied = 0;
      const step = (redo: () => void, undo: () => void) => { redo(); steps.push({ redo, undo }); };
      const attr = (el: Element, name: string, value: string | null) => {
        const was = el.getAttribute(name);
        if (was !== value) step(() => setAttr(el, name, value), () => setAttr(el, name, was));
      };
      /** Calque d'avant, sans libellé ni place : rien ne prouve que « text_21 » soit encore le même. */
      const unproven = (entry: Entry) => entry.path === undefined && !entry.text;

      if (settled) book.removed.push(...layer.removed.filter((entry) => !entry.lost && !holds(book.removed, entry)));
      // Tout retrouver avant de rien changer : supprimer ou réécrire déplacerait les repères.
      const rewritten = new Map(layer.texts.map((entry) => [clean(entry.text), clean(entry.content)]));
      const locate = (section: Section, strict: boolean) => layer[section].map(({ lost, ...entry }) =>
        ({ entry, known: lost === true, el: settled ? (lost ? null : byNumber(entry)) : byNature(entry, strict, rewritten) }));
      const found = { texts: locate("texts", true), transforms: locate("transforms", false), styles: locate("styles", false),
        removed: locate("removed", true).filter(({ entry }) => !holds(book.removed, entry)) };
      /** `pose` : true, la figure change ; false, elle l'a déjà ; null, rien n'est sûr. */
      const each = (section: keyof typeof found, pose: (el: Element, entry: Entry) => boolean | null) => {
        for (const { entry, el, known } of found[section]) {
          const done = el ? pose(el, entry) : null;
          if (done) applied += 1;
          if (done !== null) continue;
          if (!holds(book.lost[section], entry)) book.lost[section].push(entry);
          if (!settled && !known && section !== "removed") missing.push(entry);
        }
      };

      each("texts", (el, entry) => {
        if (!book.texts.has(el)) book.texts.set(el, settled ? entry.text || "" : el.textContent || "");
        if (settled || el.textContent === entry.content) return false;
        const was = Array.from(el.childNodes);
        step(() => { el.textContent = entry.content || ""; }, () => el.replaceChildren(...was));
        return true;
      });
      each("transforms", (el, entry) => {
        const now = el.getAttribute("transform") || "", held = el.getAttribute("data-orig0"), delta = clean(entry.delta);
        if (!delta) return false;
        const there = held === null && now.startsWith(delta);
        if (!there && (settled || unproven(entry))) return null;
        const own = there ? now.slice(delta.length).trim() : held ?? now;
        const slide = /^translate\((-?[\d.e+-]+),(-?[\d.e+-]+)\)$/.exec(delta);   // un simple déplacement se prolonge au lieu de s'empiler
        attr(el, "data-orig0", own);
        attr(el, "data-orig", slide ? own : null);
        attr(el, "data-dx", slide ? slide[1] : null);
        attr(el, "data-dy", slide ? slide[2] : null);
        const moved = !there && now !== (delta + " " + own).trim();
        if (moved) attr(el, "transform", (delta + " " + own).trim());
        return moved;
      });
      each("styles", (el, entry) => {
        const sets = Object.entries(entry.props || {}).map(([prop, value]) => ({ prop, value: String(value), nodes: targets(el, prop) }));
        const todo = settled ? [] : sets.flatMap(({ prop, value, nodes }) => {
          const wanted = readBack(prop, value);
          return nodes.filter((node) => node.style.getPropertyValue(prop) !== wanted).map((node) => ({ node, prop, value }));
        });
        if (!sets.some(({ nodes }) => nodes.length) || (todo.length && unproven(entry))) return null;
        for (const { prop, value } of sets) mark(el, prop, value);
        for (const { node, prop, value } of todo) {
          const was = node.getAttribute("style");
          node.style.setProperty(prop, value);
          const now = node.getAttribute("style");
          steps.push({ redo: () => setAttr(node, "style", now), undo: () => setAttr(node, "style", was) });
        }
        return todo.length > 0;
      });
      each("removed", (el, entry) => {
        if (unproven(entry)) return null;
        const parent = el.parentNode, next = el.nextSibling;
        book.removed.push(entry);
        step(() => el.remove(), () => parent.insertBefore(el, next));
        return true;
      });
      if (!settled) for (const entry of layer.added) {
        const text = svg.ownerDocument.createElementNS(SVG_NS, "text"), names = ["x", "y", "style", "transform"] as const;
        for (const name of names) setAttr(text, name, String(entry[name] ?? "") || null);
        root.AtelierSvgSanitize.sanitize(text);       // le calque est un fichier du projet, comme la figure
        text.textContent = entry.content || "";
        const taken = entry.id ? allWithId(entry.id)[0] : null, before = steps.length;
        if (taken && isAdded(taken) && taken.textContent === text.textContent) {
          for (const name of names) attr(taken, name, text.getAttribute(name));
        } else {
          text.id = entry.id || "";
          for (let n = 1; !isAdded(text) || allWithId(text.id).length; n += 1) text.id = "added_text_" + n;
          step(() => svg.appendChild(text), () => text.remove());
        }
        if (steps.length > before) applied += 1;
      }
      return { applied, missing,
        undo: () => { for (const done of steps.slice().reverse()) done.undo(); },
        redo: () => { for (const done of steps) done.redo(); } };
    }

    /** Toutes les retouches de la figure affichée, celles d'avant comprises. */
    function collect(): Layer {
      const layer = blank();
      const mine = (el: Element) => svg.contains(el) && !isAdded(el);
      for (const el of Array.from(svg.querySelectorAll("[data-orig0]")).filter(mine)) {
        const now = el.getAttribute("transform") || "", own = el.getAttribute("data-orig0") || "";
        const delta = (own && now.endsWith(own) ? now.slice(0, now.length - own.length) : now).trim();   // sa transformation d'origine reste à la fin
        if (delta) layer.transforms.push({ ...ref(el), delta });                                          // sinon : revenu à sa place
      }
      for (const el of Array.from(svg.querySelectorAll('[id^="added_text_"]'))) {
        layer.added.push({ id: el.id, x: parseFloat(el.getAttribute("x")) || 0, y: parseFloat(el.getAttribute("y")) || 0,
          content: el.textContent || "", style: el.getAttribute("style") || "", transform: el.getAttribute("transform") || "" });
      }
      layer.removed = book.removed.slice();
      const outerFirst = (a: Element, b: Element) => (a.compareDocumentPosition(b) & 4 ? -1 : 1);         // un groupe avant ce qu'il contient
      for (const el of Array.from(book.styles.keys()).filter(mine).sort(outerFirst)) layer.styles.push({ ...ref(el), props: { ...book.styles.get(el) } });
      for (const [el, original] of book.texts) {
        if (mine(el) && el.textContent !== original) layer.texts.push({ ...ref(el), text: original, content: el.textContent || "" });
      }
      for (const section of SECTIONS) for (const entry of book.lost[section]) layer[section].push({ ...entry, lost: true });
      return layer;
    }

    const copy = (from: Book): Book => {
      const lost = blank();
      for (const section of SECTIONS) lost[section] = from.lost[section].slice();
      return { styles: new Map(from.styles), texts: new Map(from.texts), removed: from.removed.slice(), lost };
    };
    return Object.freeze({
      adopt, collect, targets, mark,
      /** À appeler avant de réécrire un texte : retient ce que le script avait écrit. */
      rewrite(el: Element): void { if (!isAdded(el) && !book.texts.has(el)) book.texts.set(el, el.textContent || ""); },
      /** À appeler avant de supprimer `el` : il se nomme par rapport à ses voisins. */
      remove(el: Element): void { if (el.id && !isAdded(el)) book.removed.push(ref(el)); },
      /** Le suivi à rendre quand un geste est annulé ou rétabli. */
      snapshot: (): Book => copy(book),
      restore(from: Book): void { book = copy(from); },
    });
  }

  const publicApi = Object.freeze({ MARK, isEmpty, track });
  root.AtelierSvgLayer = publicApi;
  return publicApi;
}
installSvgLayerApi(typeof globalThis !== 'undefined' ? globalThis : window);
export type SvgLayerApi = ReturnType<typeof installSvgLayerApi>;
export type SvgLayerTracker = ReturnType<SvgLayerApi['track']>;

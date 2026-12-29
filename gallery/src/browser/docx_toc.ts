// Table des matières d'un document Word, et listes des figures et des tableaux, à
// l'écran.
//
// Le moteur écrit leurs lignes (toc.rs) : une par titre ou par légende, qui suit
// d'elle-même le geste qui la change. Il ne sait rien des pages : c'est ici qu'on
// lit où tombe chaque titre, une fois le document posé, et qu'on le lui dit. Ce
// module montre aussi la ligne sous la main, et ce que règle le clic droit.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxToc = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxTocApi);

/** Une table du document (`Para.toc` en donne le rang). `levels` : le dernier
 *  niveau de titre qu'elle montre ; `ours` : elle suit les titres d'elle-même ;
 *  `word` : réglée comme seul Word sait la suivre. */
export type DocxToc = { of: "contents" | "figure" | "table" | "other"; levels?: number; ours?: boolean; word?: boolean };
/** Une ligne : le signet de ce qu'elle nomme, le caractère où commencent ses mots,
 *  et la page écrite au bout. */
export type DocxTocLine = { name: string; at: number; page?: string };
/** Des lignes ajoutées (ou retirées, `by` négatif) devant le paragraphe de rang `from`. */
export type DocxTocShift = { from: number; by: number };
type Seg = { text: string; kind: string; label?: string; rev?: string; link?: string; refers?: string; turns?: boolean };
type Para = { id: string; text: string; segments: Seg[]; toc?: number; anchors?: string[] };
type Model = { paragraphs: Para[]; tocs?: DocxToc[] };
type Op = Record<string, unknown>;
/** Rangée d'un menu commun (docx_studio.ts, `Item`). */
type Item = { label: string; html?: string; sep?: boolean; disabled?: boolean; icon?: string; key?: string; row?: Item[]; grid?: string; make?: (row: HTMLElement) => void; run?: () => void };
/** Ce que le module demande à l'éditeur. */
export type TocHost = {
  paper: HTMLElement;
  /** Ce qui défile : les teintes s'y posent, et suivent le texte. */
  scroller: HTMLElement;
  model(): Model | null;
  /** Où mène chaque signet, son nom en minuscules. */
  homes(m: Model): Map<string, number>;
  /** Le paragraphe à l'écran ; `awake` : il est à la vue, ou tout près. */
  node(idx: number): HTMLElement | null;
  awake(el: Element | null): boolean;
  /** Un menu est ouvert, on glisse quelque chose. */
  busy(): boolean;
  /** Le document est posé jusqu'à sa dernière page, et rien n'attend sa réponse. */
  settled(): boolean;
  /** Le numéro de la page d'un paragraphe, comme sa feuille le porte ; vide : le document n'en a pas. */
  page(idx: number): string;
  ref(idx: number): string;
  /** Le rang du paragraphe `idx`, où qu'un autre geste l'ait mené depuis. */
  track(idx: number): () => number;
  structural(fn: () => Promise<void>): void;
  /** Envoie une retouche ; `place` : le curseur va où la base le dit, sinon il reste sur son texte. */
  send(op: Op, place?: boolean): Promise<boolean>;
  /** Envoie les pages, sans déranger ce qu'on fait. */
  turn(op: Op): Promise<void>;
  /** Met au presse-papiers le passage choisi, sinon la table, du paragraphe `first` à `last`. */
  copy(first: number, last: number): boolean;
  /** Colle au curseur. */
  paste(): void;
  status(text: string, err?: boolean): void;
  closeMenu(): void;
  icon(name: "again" | "trash", size?: number): string;
  /** Comment on suit une ligne : « ⌘-clic », ou « Ctrl+clic » hors du Mac. */
  follow: string;
};

function createDocxTocApi() {
  "use strict";
  const live = (s: Seg) => s.rev !== "del" && s.rev !== "moveFrom";
  const len = (s: string) => Array.from(s).length;

  // ---- ce que dit une table
  /** La ligne que dit un paragraphe ; `null` : le titre de la table, ou autre chose. */
  function lineOf(p?: Para): DocxTocLine | null {
    if (!p || p.toc === undefined) return null;
    const own = p.segments.filter((s) => live(s) && s.kind === "field" && s.label === "toc" && s.link?.startsWith("#"));
    if (!own.length) return null;
    const said = own.map((s) => s.text).join(""), end = said.lastIndexOf("\t"), page = said.slice(end + 1).trim();
    // Devant la dernière tabulation, une autre sépare le numéro du titre.
    const lead = end > 0 ? said.lastIndexOf("\t", end - 1) + 1 : 0;
    return { name: own[0].link!.slice(1), at: len(p.text.slice(0, p.text.indexOf(said)) + said.slice(0, lead)), ...(end >= 0 ? { page } : {}) };
  }
  /** Du premier au dernier paragraphe de la table de rang `k` ; `null` : elle n'y est plus. */
  function spanOf(m: Model, k: number): [number, number] | null {
    const first = m.paragraphs.findIndex((p) => p.toc === k);
    if (first < 0) return null;
    let last = first;
    while (m.paragraphs[last + 1]?.toc === k) last++;
    return [first, last];
  }
  /** La table où tient tout ce qui va du paragraphe `a` au paragraphe `b` ; −1 : aucune. */
  function holding(m: Model, a: number, b = a): number {
    const k = m.paragraphs[a]?.toc;
    return k !== undefined && k === m.paragraphs[b]?.toc ? k : -1;
  }
  /** Les renvois « page 3 » que nous tenons à jour (`crossref.rs`, `turns`). */
  const turning = (p: Para) => p.segments.filter((s) => s.turns && live(s));
  /** Les pages qui ne sont plus celles que montrent nos tables, la table `asked`, et nos renvois. */
  function stale(m: Model, homes: Map<string, number>, page: (idx: number) => string, asked = -1): Record<string, string> {
    const out: Record<string, string> = {};
    for (const p of m.paragraphs) {
      for (const s of turning(p)) {
        const at = homes.get(s.refers!.toLowerCase()), n = at === undefined ? "" : page(at);
        if (n && n !== s.text) out[s.refers!] = n;
      }
      if (p.toc === undefined || !(m.tocs?.[p.toc]?.ours || p.toc === asked)) continue;
      const line = lineOf(p), at = line ? homes.get(line.name.toLowerCase()) : undefined;
      if (line?.page === undefined || at === undefined) continue;
      const n = page(at);
      if (n && n !== line.page) out[line.name] = n;
    }
    return out;
  }
  /** Où va le rang `idx`, une fois ces lignes ajoutées et retirées, l'une après l'autre. */
  const shifted = (idx: number, moved: readonly DocxTocShift[] = []) => moved.reduce((k, s) => (k >= s.from ? k + s.by : k), idx);

  // ---- à l'écran
  /** Le blanc autour d'une teinte : à gauche, à droite, dessus, dessous. */
  const PAD = { x: 6, right: 6, top: 3, bottom: 3 };
  type Box = { left: number; top: number; right: number; bottom: number };

  function mount(host: TocHost) {
    const { paper, scroller } = host;
    const layer = document.createElement("div");
    layer.id = "tocui";
    layer.setAttribute("aria-hidden", "true");
    scroller.append(layer);
    const tip = document.createElement("div");
    tip.className = "toctip";
    tip.setAttribute("role", "tooltip");
    tip.append("Aller au titre", Object.assign(document.createElement("b"), { textContent: host.follow }));
    document.body.append(tip);

    /** Le cadre des mots d'une ligne, du numéro à la page. */
    function boxOf(idx: number): Box | null {
      const el = host.node(idx);
      if (!el || !host.awake(el)) return null;
      const r = document.createRange();
      r.selectNodeContents(el);
      const b = r.getBoundingClientRect();
      return b.width ? { left: b.left, top: b.top, right: b.right, bottom: b.bottom } : null;
    }
    /** Teinte ces cadres. Les lignes d'une même feuille n'en font qu'un. */
    function tint(boxes: Box[]) {
      const own: Box[] = [];
      for (const b of boxes) {
        const last = own[own.length - 1];
        if (last && b.top - last.bottom < 2 * (b.bottom - b.top)) Object.assign(last, { left: Math.min(last.left, b.left), right: Math.max(last.right, b.right), bottom: b.bottom });
        else own.push({ ...b });
      }
      const o = scroller.getBoundingClientRect();
      layer.replaceChildren(...own.map((b) => {
        const i = document.createElement("i");
        i.style.cssText = `left:${b.left - o.left + scroller.scrollLeft - PAD.x}px;top:${b.top - o.top + scroller.scrollTop - PAD.top}px;width:${b.right - b.left + PAD.x + PAD.right}px;height:${b.bottom - b.top + PAD.top + PAD.bottom}px`;
        return i;
      }));
      layer.classList.toggle("on", own.length > 0);
    }

    // ---- la ligne sous la main
    /** Son rang, et l'attente avant de dire comment la suivre. */
    let over = -1, timer = 0;
    /** Une table entière est teintée : son menu est ouvert. */
    let held = false;
    function hide() {
      clearTimeout(timer);
      over = -1;
      tip.classList.remove("show");
      if (!held) layer.classList.remove("on");
    }
    function tell(idx: number) {
      const el = host.node(idx), line = lineOf(host.model()?.paragraphs[idx]), b = boxOf(idx);
      if (!el || !line || !b) return;
      // Sous le premier mot du titre, passé son numéro.
      const chips = Array.from(el.querySelectorAll<HTMLElement>("[data-off]")), first = chips.find((c) => Number(c.dataset.off) + Number(c.dataset.len) > line.at);
      const x = first ? first.getBoundingClientRect().left : b.left;
      tip.style.left = `${Math.round(Math.max(8, Math.min(innerWidth - tip.offsetWidth - 8, x)))}px`;
      const below = b.bottom + PAD.bottom + 6;
      tip.style.top = `${Math.round(below + tip.offsetHeight <= innerHeight - 8 ? below : b.top - PAD.top - 6 - tip.offsetHeight)}px`;
      tip.classList.add("show");
    }
    paper.addEventListener("mousemove", (e) => {
      const m = host.model(), el = e.buttons || held || host.busy() || !m?.tocs?.length ? null : (e.target as Element).closest?.<HTMLElement>(".d-p[data-idx]");
      const idx = el ? Number(el.dataset.idx) : -1, on = idx >= 0 && lineOf(m!.paragraphs[idx]) ? idx : -1;
      if (on === over) return;
      hide();
      const b = on >= 0 && boxOf(on);
      if (!b) return;
      over = on;
      tint([b]);
      timer = window.setTimeout(() => { if (over === on) tell(on); }, 350);
    }, { passive: true });
    paper.addEventListener("mouseleave", hide);
    for (const k of ["mousedown", "keydown"] as const) window.addEventListener(k, (e) => { if (!["Meta", "Control"].includes((e as KeyboardEvent).key)) hide(); }, { capture: true, passive: true });
    window.addEventListener("scroll", hide, { capture: true, passive: true });

    // ---- le menu du clic droit
    /** Teinte la table de rang `k` jusqu'à `drop`. */
    function hold(k: number) {
      hide();
      const m = host.model()!, span = spanOf(m, k);
      if (!span) return;
      const boxes: Box[] = [];
      for (let i = span[0]; i <= span[1]; i++) { const b = lineOf(m.paragraphs[i]) && boxOf(i); if (b) boxes.push(b); }
      held = boxes.length > 0;
      tint(boxes);
    }
    function drop() {
      if (!held) return;
      held = false;
      layer.classList.remove("on");
    }
    /** Refait la table où est le paragraphe `at`. */
    function update(at: () => number, levels?: number) {
      host.structural(async () => {
        const paragraph = host.ref(at());
        if (await host.send({ op: "update_toc", paragraph, ...(levels ? { levels } : {}) })) due(at);
      });
    }
    function remove(at: () => number) {
      host.structural(async () => { await host.send({ op: "delete_toc", paragraph: host.ref(at()) }, true); });
    }
    /** Ce qu'on fait de la table de rang `k` ; `title` : le curseur est dans son titre. */
    function items(k: number, title: boolean): Item[] {
      const m = host.model()!, t = m.tocs![k], [first, last] = spanOf(m, k)!, at = host.track(first);
      const name = t.of === "contents" ? "la table" : "la liste";
      const pick = (row: HTMLElement) => {
        row.classList.add("toc-lv");
        const said = document.createElement("span"), seg = document.createElement("span");
        said.textContent = "Niveaux";
        seg.className = "porte";
        seg.setAttribute("role", "radiogroup");
        seg.setAttribute("aria-label", "Niveaux de titres à montrer");
        for (const n of [1, 2, 3]) {
          const b = document.createElement("button"), on = Math.min(t.levels ?? 3, 3) === n;
          b.type = "button";
          b.className = "mi porte-b";
          b.textContent = String(n);
          b.setAttribute("role", "radio");
          b.setAttribute("aria-checked", String(on));
          b.setAttribute("aria-label", n > 1 ? `Titres 1 à ${n}` : "Titres 1 seulement");
          b.addEventListener("mousedown", (e) => e.preventDefault());
          b.addEventListener("click", () => { host.closeMenu(); if ((t.levels ?? 3) !== n) update(at, n); });
          seg.append(b);
        }
        row.replaceChildren(said, seg);
      };
      const copy = () => host.copy(at(), at() + last - first);
      return [
        { label: `Mettre à jour ${name}`, icon: host.icon("again", 14), disabled: !!t.word, run: () => update(at) },
        ...(t.of === "contents" && !t.word ? [{ label: "Niveaux", row: [], make: pick }] : []),
        { label: `Retirer ${name}`, icon: host.icon("trash", 14), run: () => remove(at) },
        { label: "", sep: true },
        { label: "Couper", key: "⌘X", run: () => { if (copy()) remove(at); } },
        { label: "Copier", key: "⌘C", run: copy },
        // Son titre s'écrit comme le reste ; ses lignes, non.
        { label: "Coller", key: "⌘V", disabled: !title, run: () => host.paste() },
      ];
    }

    // ---- les pages
    /** Des pages sont à relire ; `asked` : où est la table qu'on vient de demander. */
    let wanted = false, asked: (() => number) | null = null, since = 0, wait = 0;
    /** Le temps qu'un document finisse de se poser, au-delà duquel on y renonce. */
    const PATIENCE = 60_000;
    /** On vient de retoucher le document : dès qu'il est posé, ses tables disent ses pages. */
    function due(table?: () => number) {
      const m = host.model();
      if (!m?.tocs?.length && !m?.paragraphs.some((p) => turning(p).length)) return;
      if (table) asked = table;
      wanted = true;
      since = performance.now();
      clearTimeout(wait);
      wait = window.setTimeout(look, 300);
    }
    /** Ce qu'on attendait n'a plus lieu d'être : un geste défait, un document relu. */
    function forget() {
      wanted = false;
      asked = null;
      clearTimeout(wait);
    }
    function look() {
      const m = host.model();
      if (!wanted || !m) return;
      if (!host.settled()) {
        if (performance.now() - since < PATIENCE) wait = window.setTimeout(look, 120); else forget();
        return;
      }
      const at = asked ? asked() : -1, k = at >= 0 ? holding(m, at) : -1, pages = stale(m, host.homes(m), host.page, k);
      forget();
      if (Object.keys(pages).length) void host.turn({ op: "toc_pages", ...(k >= 0 ? { paragraph: host.ref(at) } : {}), pages });
    }

    return { hide, hold, drop, items, due, forget };
  }

  return { lineOf, spanOf, holding, stale, shifted, mount };
}
export type DocxTocApi = ReturnType<typeof createDocxTocApi>;
export type DocxTocUi = ReturnType<DocxTocApi["mount"]>;

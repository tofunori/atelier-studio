// Les références du texte d'un document Word : la fiche de l'article au
// survol, et d'un clic l'article à la phrase citée.
//
// Le document n'en garde rien. Le moteur lit un paragraphe quand le pointeur y
// entre (`/docx/references`) ; ce module souligne la référence survolée sans
// toucher au texte, montre sa fiche et l'ouvre. Un clic dans le texte y pose le
// curseur comme avant : on ouvre par la fiche, ou avec ⌘ (Ctrl hors du Mac).
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxReferences = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxReferencesApi);

/** L'article de Zotero que désigne une référence. */
export type DocxArticle = { ref: string; title: string; authors: string[]; source: string; year: string; pdf: boolean };
/** Une référence du paragraphe, de `start` à `end` dans son texte. */
export type DocxReference = {
  start: number; end: number;
  /** La page citée, celle de la revue. */
  page?: string;
  /** La phrase où elle est, et ce qui la précède. */
  claim: string; before?: string;
  /** Son entrée dans la liste de références, et son DOI. */
  entry?: string; doi?: string;
  item: DocxArticle | null;
};
/** Une citation de Zotero dans le texte d'un paragraphe. */
export type DocxLiveCite = { start: number; end: number; cite: string };
type Seg = { text: string; rev?: string; cite?: string };
/** Ce que le module demande à l'éditeur. */
export type ReferenceHost = {
  paper: HTMLElement;
  /** Les morceaux d'un paragraphe tel qu'on le voit. */
  segments(idx: number): Seg[] | null;
  /** Un menu est ouvert, on glisse quelque chose : ce n'est pas le moment d'une fiche. */
  busy(): boolean;
  read(text: string, live: DocxLiveCite[]): Promise<DocxReference[]>;
  /** Ouvre l'article à la phrase que cite `text`. */
  open(r: DocxReference, text: string): void;
  link(url: string): void;
  esc(text: string): string;
  icon(name: "forward" | "outside", size?: number): string;
};

function createDocxReferencesApi() {
  "use strict";
  const live = (s: Seg) => s.rev !== "del" && s.rev !== "moveFrom";
  /** Une référence a une année ; les autres paragraphes ne se lisent pas. */
  const DATED = /(?:19|20)\d\d/;
  const readable = (text: string, cites: DocxLiveCite[]) => cites.length > 0 || DATED.test(text);

  /** Le texte d'un paragraphe, et ses citations de Zotero. */
  function textOf(segs: Seg[]): { text: string; live: DocxLiveCite[] } {
    let text = "";
    const cites: DocxLiveCite[] = [];
    for (const s of segs) if (live(s)) {
      const start = text.length;
      text += s.text;
      if (s.cite && s.text) cites.push({ start, end: text.length, cite: s.cite });
    }
    return { text, live: cites };
  }

  /** « Solberg », « Solberg et Nakamura », « Solberg et al. » */
  const signed = (names: string[]) => (names.length > 3 ? `${names[0]} et al.` : names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} et ${names[names.length - 1]}`);
  const doiUrl = (doi: string) => `https://doi.org/${doi.split("/").map(encodeURIComponent).join("/")}`;
  /** Ce que fait un clic sur sa fiche. */
  const act = (r: DocxReference): "read" | "doi" | null => (r.item?.pdf ? "read" : r.doi ? "doi" : null);

  /** La fiche d'une référence. */
  function cardHtml(r: DocxReference, { esc, icon }: Pick<ReferenceHost, "esc" | "icon">): string {
    const does = act(r), page = r.page ? `p. ${r.page}` : "";
    const what = r.item
      ? `<b>${esc(r.item.title)}</b><span>${esc(signed(r.item.authors))}</span><span>${[r.item.source, r.item.year, page].filter(Boolean).map(esc).join(" · ")}</span>`
      : `<p>${esc(r.entry || "")}</p>`;
    const none = r.item?.pdf ? "" : `<span class="cx-none">${r.item ? "Pas de PDF dans Zotero" : "Pas dans Zotero"}</span>`;
    const go = does && `<button type="button" class="btn cx-go" tabindex="-1">${does === "read" ? `Voir la phrase${icon("forward", 14)}` : `Ouvrir le DOI${icon("outside", 14)}`}</button>`;
    return `${what}<div class="cx-foot">${none}${go || ""}</div>`;
  }

  const WAIT = 280, GRACE = 260, FRESH = 15_000, RETRY = 1000, KEPT = 200;

  function mount(host: ReferenceHost) {
    const { paper } = host;
    const card = document.createElement("div");
    card.className = "refcard cxcard";
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", "Article cité");
    document.body.append(card);

    // ---- ce que dit chaque paragraphe
    type Read = { at: number; found: DocxReference[]; asked?: Promise<void> };
    const reads = new Map<string, Read>();
    /** Les références déjà lues de ce texte ; les demande, ou les redemande, au besoin. */
    function lookup(text: string, cites: DocxLiveCite[], then: () => void): DocxReference[] {
      const key = `${cites.map((c) => c.cite).join()}\n${text}`;
      let read = reads.get(key);
      if (!read) {
        reads.set(key, read = { at: 0, found: [] });
        if (reads.size > KEPT) reads.delete(reads.keys().next().value!);
      }
      if (!read.asked && Date.now() - read.at > FRESH) {
        const mine = read;
        mine.asked = host.read(text, cites).then((found) => { mine.found = found; mine.at = Date.now(); }, () => { mine.at = Date.now() - FRESH + RETRY; }).then(() => { mine.asked = undefined; then(); });
      }
      return read.found;
    }

    // ---- où est une référence à l'écran
    const cp = (s: string) => Array.from(s).length;
    /** Le caractère `off` (en points de code) du paragraphe, dans la page. */
    function pointAt(el: HTMLElement, off: number, end: boolean): [Node, number] | null {
      for (const span of Array.from(el.querySelectorAll<HTMLElement>(":scope>[data-off]:not([data-del])"))) {
        const from = Number(span.dataset.off), to = from + Number(span.dataset.len);
        // La fin d'un mot est au bout de son morceau, son début en tête du suivant.
        if (end ? off <= from || off > to : off < from || off >= to) continue;
        const walk = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
        for (let left = off - from; walk.nextNode();) {
          const t = walk.currentNode as Text, n = cp(t.data);
          if (end ? left <= n : left < n) return [t, Array.from(t.data).slice(0, left).join("").length];
          left -= n;
        }
        return null;
      }
      return null;
    }
    function rangeOf(el: HTMLElement, text: string, r: DocxReference): Range | null {
      const a = pointAt(el, cp(text.slice(0, r.start)), false), b = pointAt(el, cp(text.slice(0, r.end)), true);
      if (!a || !b) return null;
      const range = document.createRange();
      range.setStart(...a);
      range.setEnd(...b);
      return range;
    }

    type Spot = { r: DocxReference; range: Range; text: string; rect: DOMRect; chip: HTMLElement | null };
    let point: { x: number; y: number; target: Element } | null = null;
    /** La référence sous ce point de la page. */
    function spotAt(at: { x: number; y: number; target: Element }): Spot | null {
      const el = at.target.closest<HTMLElement>(".d-p");
      if (!el || !paper.contains(el)) return null;
      const segs = host.segments(Number(el.dataset.idx));
      if (!segs) return null;
      const { text, live: cites } = textOf(segs);
      if (!readable(text, cites)) return null;
      for (const r of lookup(text, cites, reread)) {
        const range = rangeOf(el, text, r);
        const rect = range && Array.from(range.getClientRects()).find((q) => at.x >= q.left && at.x <= q.right && at.y >= q.top - 1 && at.y <= q.bottom + 1);
        if (rect) return { r, range, text, rect, chip: at.target.closest<HTMLElement>(".chip.cite") };
      }
      return null;
    }

    // ---- la fiche
    let over: Spot | null = null, wait = 0, gone = 0, title: string | null = null;
    const cited = ({ r, text }: Spot) => text.slice(r.start, r.end);
    /** La référence où l'on vient de cliquer : on y écrit, sa fiche attend qu'on y revienne. */
    let quiet: string | null = null;
    /** Un clic avant que le paragraphe soit lu : sa référence n'est pas encore connue. */
    let early: typeof point = null;
    function reread() {
      if (early) { const spot = spotAt(early); quiet = spot && cited(spot); early = null; }
      if (point && !card.classList.contains("show")) aim(point);
    }
    const line = typeof Highlight === "function" && CSS.highlights ? new Highlight() : null;
    if (line) CSS.highlights.set("docx-cited", line);

    function hide() {
      clearTimeout(wait);
      clearTimeout(gone);
      gone = 0;
      if (!over) return;
      if (title !== null) over.chip?.setAttribute("title", title);
      title = null;
      over = null;
      line?.clear();
      document.body.classList.remove("cx-on");
      card.classList.remove("show");
    }
    function enter(spot: Spot) {
      hide();
      over = spot;
      line?.add(spot.range);
      document.body.classList.add("cx-on");
      // La bulle d'une citation de Zotero couvrirait la fiche.
      title = spot.chip?.getAttribute("title") ?? null;
      spot.chip?.removeAttribute("title");
    }
    function show() {
      if (!over || host.busy() || !over.range.startContainer.isConnected) return hide();
      card.innerHTML = cardHtml(over.r, host);
      card.classList.toggle("live", !!act(over.r));
      // Sous la ligne que touche le pointeur, sinon au-dessus.
      const { rect } = over, w = card.offsetWidth, h = card.offsetHeight, below = rect.bottom + 6;
      card.style.left = `${Math.round(Math.max(8, Math.min(innerWidth - w - 8, rect.left)))}px`;
      card.style.top = `${Math.round(below + h <= innerHeight - 8 || rect.top - h - 6 < 8 ? below : rect.top - h - 6)}px`;
      card.classList.add("show");
    }
    const same = (a: Spot | null, b: Spot | null) => !!a && !!b && a.text === b.text && a.r.start === b.r.start;
    function aim(at: { x: number; y: number; target: Element }) {
      const spot = host.busy() ? null : spotAt(at);
      if (!early && (!spot || cited(spot) !== quiet)) quiet = null;
      if (spot && same(spot, over)) { clearTimeout(gone); gone = 0; return; }
      if (spot) {
        enter(spot);
        if (quiet === null) wait = window.setTimeout(show, WAIT);
        return;
      }
      // Le temps d'aller du texte à la fiche.
      if (over && !gone) gone = window.setTimeout(hide, card.classList.contains("show") ? GRACE : 0);
    }
    function open(spot: Spot) {
      const does = act(spot.r);
      hide();
      quiet = cited(spot);
      if (does === "read") host.open(spot.r, spot.text);
      else if (does === "doi") host.link(doiUrl(spot.r.doi!));
    }

    document.addEventListener("pointermove", (e) => {
      if (e.buttons || e.pointerType === "touch") { point = null; return; }
      const target = e.target as Element;
      if (card.contains(target)) { clearTimeout(gone); gone = 0; return; }
      aim(point = { x: e.clientX, y: e.clientY, target });
    }, { passive: true });
    document.documentElement.addEventListener("pointerleave", (e) => { if (e.pointerType !== "touch") { point = null; hide(); } });
    window.addEventListener("blur", hide);
    // Un autre onglet a pris la place du Word : rien ne l'attend au retour.
    document.addEventListener("visibilitychange", () => { if (document.hidden) { point = null; hide(); } });
    window.addEventListener("scroll", () => { point = null; hide(); }, { capture: true, passive: true });
    window.addEventListener("keydown", (e) => { if (!e.metaKey && !e.ctrlKey) { if (over) quiet = cited(over); hide(); } }, { capture: true, passive: true });
    paper.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "touch") return;
      const at = { x: e.clientX, y: e.clientY, target: e.target as Element }, spot = over ?? spotAt(at);
      hide();
      quiet = spot && cited(spot);
      early = spot ? null : at;
    }, { capture: true, passive: true });
    // Cliquer la fiche ne prend pas le clavier au document.
    card.addEventListener("mousedown", (e) => e.preventDefault());
    card.addEventListener("click", () => { if (over && act(over.r)) open(over); });
    // Au doigt, rien ne survole : toucher une référence montre sa fiche.
    paper.addEventListener("click", (e) => {
      if ((e as PointerEvent).pointerType !== "touch") return;
      const spot = host.busy() ? null : spotAt({ x: e.clientX, y: e.clientY, target: e.target as Element });
      if (!spot || spot.chip) return hide();
      enter(spot);
      show();
    });

    return {
      hide,
      /** La référence sous un clic, à ouvrir. */
      at: (e: MouseEvent) => spotAt({ x: e.clientX, y: e.clientY, target: e.target as Element }),
      open,
    };
  }

  return { textOf, readable, signed, doiUrl, act, cardHtml, mount };
}
export type DocxReferencesApi = ReturnType<typeof createDocxReferencesApi>;

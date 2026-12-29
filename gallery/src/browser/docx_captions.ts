// Légendes et renvois d'un document Word, à l'écran.
//
// Une légende nomme une figure, un tableau, une équation ; un renvoi la cite
// ailleurs dans le texte, et garde son numéro. Le moteur tient les numéros et
// dit de chaque légende comment elle se cite (`Para.legend`). Ce module en fait
// ce qu'on voit : le menu d'un numéro, la liste où choisir ce qu'on cite, la
// carte au survol d'un renvoi, et la teinte d'un numéro qui vient de changer.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxCaptions = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxCaptionsApi);

/** Ce qu'écrit un renvoi, sous chacune de ses formes. */
export type DocxCite = {
  /** « Figure 2 », « Équation (3) ». */
  full: string;
  /** « Fig. 2 », quand le mot s'abrège. */
  short?: string;
  /** « 2 », « (3) ». */
  number: string;
};
/** Une de ces formes, au nom que le moteur lui donne ; les deux autres disent où
 *  est ce qu'on cite : « page 3 », « ci-dessus ». */
export type DocxForm = keyof DocxCite | "page" | "above";
/** Ce qui suit le numéro d'une légende : « : », « . », une tabulation, une espace. */
export type DocxAfter = "colon" | "dot" | "tab" | "space";
/** L'allure commune des légendes : celle de Word, ou celle qu'avait le document ;
 *  `chapter` : ce qui sépare le numéro du chapitre du leur, s'ils en portent un. */
export type DocxLook = { look: "word" | "template"; chapter?: string | null; after: DocxAfter };
/** Où en sont celles du document. `chapters` : ses chapitres ont un numéro à leur
 *  donner ; `template` : ce que met après le numéro le gabarit qu'il a. */
export type DocxLooks = DocxLook & { count: number; chapters: boolean; template?: DocxAfter };
/** Légende d'une figure, d'un tableau, d'une équation : son mot, le numéro
 *  écrit au caractère `at`, et le caractère où commence ce qu'elle dit.
 *  `auto` : Word tient le numéro ; sinon il est tapé. */
export type DocxLegend = {
  kind: "figure" | "table" | "equation" | "other"; label: string; number: string; at: number; text: number; auto?: boolean; cite: DocxCite;
};
/** Les mots des légendes, dans la langue du document. */
export type DocxWords = { figure: string; table: string; equation: string; above: string; below: string };
/** De quel côté de ce qu'elle nomme se tient une légende. */
export type DocxSide = "above" | "below";
/** Ce que nomme une légende : un paragraphe d'à côté (celui d'une image, un de
 *  ceux d'un tableau), ou, sans `side`, sa propre ligne. */
export type DocxNamed = { at: number; side?: DocxSide };
/** Une légende du document ; `at` : le rang de son paragraphe. */
export type DocxCaption = { at: number; legend: DocxLegend; words: string };
/** Les numéros tapés à la main que le document compte désormais. */
export type DocxNumbered = { captions: number; mentions: number };
type Seg = {
  text: string; kind: string; label?: string; rev?: string; media?: string; width?: number; height?: number; crop?: number[];
  latex?: string; tag?: string; refers?: string; link?: string;
};
type Para = {
  id: string; para_id?: string; text: string; segments: Seg[]; story?: string; cell?: [number, number, number];
  figure?: { caption?: string }; legend?: DocxLegend; anchors?: string[]; no_read?: boolean;
};
type Model = { paragraphs: Para[]; tables?: { caption?: DocxSide }[]; words?: DocxWords; captions?: DocxLooks };
type Op = Record<string, unknown>;
/** Rangée d'un menu commun (docx_studio.ts, `Item`). */
type Item = { label: string; on?: boolean; sep?: boolean; icon?: string; run?: () => void };
/** Ce que le module demande à l'éditeur. */
export type CaptionHost = {
  paper: HTMLElement;
  /** Le document tel qu'on le voit. */
  model(): Model | null;
  /** Le paragraphe d'origine d'une copie décalée : le même tant qu'il dit la même chose. */
  rootOf(p: object): object;
  /** Le paragraphe à l'écran ; `awake` : il est à la vue, ou tout près. */
  node(idx: number): HTMLElement | null;
  awake(el: Element | null): boolean;
  /** La vue ne s'édite pas. */
  locked(): boolean;
  /** Un menu est ouvert, on glisse quelque chose : ce n'est pas le moment d'une carte. */
  busy(): boolean;
  /** Le numéro de la page d'un paragraphe ; vide : le document n'en a pas. */
  page(idx: number): string;
  /** Amène ces paragraphes à l'écran ; le curseur reste où il est. */
  show(first: number, last: number): void;
  /** Un paragraphe en HTML, d'un caractère à un autre. */
  html(idx: number, from?: number, to?: number): string;
  /** L'adresse d'une image du paragraphe. */
  image(idx: number, s: Seg): string;
  /** Dessine une équation, dès que ses polices sont là. */
  math(el: HTMLElement, latex: string): Promise<void>;
  ref(idx: number): string;
  /** Le rang du paragraphe `idx`, où qu'un autre geste l'ait mené depuis. */
  track(idx: number): () => number;
  structural(fn: () => Promise<void>): void;
  send(op: Op): Promise<boolean>;
  /** Met un renvoi au presse-papiers. */
  copy(idx: number): void;
  /** Règle l'allure de toutes les légendes, à côté de celle-ci. */
  look(idx: number): void;
  status(text: string, err?: boolean): void;
  /** Sans accent ni majuscule ; sans balise. */
  plain(text: string): string;
  esc(text: string): string;
  icon(name: "caption" | "captionUp" | "refer" | "table" | "search", size?: number): string;
  /** Comment on suit un renvoi : « ⌘ clic », ou « Ctrl+clic » hors du Mac. */
  follow: string;
};

function createDocxCaptionsApi() {
  "use strict";
  const live = (s: Seg) => s.rev !== "del" && s.rev !== "moveFrom";
  const len = (s: string) => Array.from(s).length;
  const slice = (s: string, from: number, to?: number) => Array.from(s).slice(from, to).join("");
  const imageIn = (p?: Para) => p?.segments.find((s) => s.media && live(s));
  const mathIn = (p?: Para) => p?.segments.find((s) => s.latex !== undefined && live(s));
  const sameTable = (p?: Para, q?: Para) => !!p?.cell && !!q?.cell && p.cell[0] === q.cell[0] && (p.story || "") === (q.story || "");
  const sameRow = (p?: Para, q?: Para) => sameTable(p, q) && p!.cell![1] === q!.cell![1];

  // ---- ce que nomme une légende
  /** `null` : ce qu'elle nomme n'est pas à côté d'elle. */
  function named(m: Model, k: number): DocxNamed | null {
    const P = m.paragraphs, p = P[k], l = p?.legend;
    if (!l) return null;
    if (l.kind === "equation") {
      if (mathIn(p)) return { at: k };
      // Le numéro dans sa propre cellule : l'équation est sur la même rangée.
      for (const step of [-1, 1]) for (let q = k + step; sameRow(P[q], p); q += step) if (mathIn(P[q])) return { at: q };
      return null;
    }
    if (imageIn(p)) return { at: k };
    for (const [at, side] of [[k + 1, "above"], [k - 1, "below"]] as const) {
      const q = P[at];
      if (!q || (q.story || "") !== (p.story || "")) continue;
      if (q.figure?.caption === p.id) return { at, side };
      if (q.cell && !sameTable(q, p) && m.tables?.[q.cell[0]]?.caption === side) return { at, side };
    }
    return null;
  }
  /** Du premier au dernier paragraphe d'une légende et de ce qu'elle nomme. */
  function spanOf(m: Model, k: number): [number, number] {
    const P = m.paragraphs, at = named(m, k)?.at ?? k;
    let first = Math.min(k, at), last = Math.max(k, at);
    if (!sameTable(P[at], P[k])) {
      while (sameTable(P[first - 1], P[at])) first--;
      while (sameTable(P[last + 1], P[at])) last++;
    }
    return [first, last];
  }

  /** L'image ou le tableau du paragraphe `k` a déjà une légende. */
  function captioned(m: Model, k: number): boolean {
    const p = m.paragraphs[k];
    return !!p.legend || !!(p.cell && m.tables?.[p.cell[0]]?.caption) || [k - 1, k + 1].some((q) => named(m, q)?.at === k);
  }

  // ---- les légendes du document
  const lists = new WeakMap<Model, DocxCaption[]>();
  /** Celles du corps, dans l'ordre, avec ce qu'elles disent. */
  function list(m: Model): DocxCaption[] {
    let out = lists.get(m);
    if (!out) {
      out = m.paragraphs.flatMap((p, at) => (p.legend && !p.no_read && !p.story
        ? [{ at, legend: p.legend, words: slice(p.text, p.legend.text).replace(/[\s\uFFFC]+/g, " ").trim() }] : []));
      lists.set(m, out);
    }
    return out;
  }
  /** La plus proche du paragraphe `at` ; à égale distance, celle qui le suit. */
  function near(all: readonly DocxCaption[], at: number): number {
    let best = -1, far = Infinity;
    all.forEach((c, k) => { const d = Math.abs(c.at - at); if (d <= far) { far = d; best = k; } });
    return best;
  }

  // ---- le numéro d'une équation
  const isTag = (l?: DocxLegend) => l?.kind === "equation" && !l.label;
  /** Celui que porte déjà la ligne du paragraphe `k`, ou sa rangée dans un tableau ; vide : aucun. */
  function tagAt(m: Model, k: number): string {
    const P = m.paragraphs, own = P.find((p, q) => (q === k || sameRow(p, P[k])) && isTag(p.legend));
    return own?.legend!.cite.number || "";
  }
  /** Celui que prendrait une équation posée au paragraphe `k`, écrit comme celui d'avant, sinon d'après. */
  function nextTag(m: Model, k: number): string {
    const all = list(m).filter((c) => isTag(c.legend)), before = all.filter((c) => c.at <= k).pop();
    const { number } = (before || all[0])?.legend.cite || { number: "(1)" };
    return before ? number.replace(/\d+(?=\D*$)/, (n) => String(Number(n) + 1)) : number;
  }

  // ---- les signets
  const homesOf = new WeakMap<Model, Map<string, number>>();
  /** Où mène chaque signet cité, son nom en minuscules, comme Word les compare. */
  function homes(m: Model): Map<string, number> {
    let out = homesOf.get(m);
    if (!out) {
      homesOf.set(m, (out = new Map([["_top", 0]])));
      m.paragraphs.forEach((p, k) => { for (const name of p.anchors || []) out!.set(name.toLowerCase(), k); });
    }
    return out;
  }

  // ---- les numéros
  const COUNTED = new Set(["seq", "ref", "styleref"]);
  const counted = (s: Seg) => live(s) && (s.tag !== undefined || (s.kind === "field" && COUNTED.has(s.label || "")));
  /** Un numéro ne va pas plus loin (« Extended Data Fig. 12 »). */
  const LONG = 40;
  /** Les numéros que Word tient dans ce paragraphe, et leur morceau. */
  const tally = (p: Para) => p.segments.flatMap((s, seg) => (counted(s) ? [{ seg, n: s.tag ?? s.text }] : []));
  /** Les morceaux de `now` dont le numéro n'est plus celui qu'il avait dans
   *  `was`, le même paragraphe avant le geste. S'il a gagné ou perdu des
   *  numéros, ils se lisent dans son texte d'alors, où ils pouvaient être tapés
   *  à la main : autour d'eux rien n'a changé, sinon aucun. Un renvoi qu'on
   *  vient d'ajouter n'en est pas un. */
  function recounted(was: Para, now: Para): number[] {
    const had = tally(was), has = tally(now);
    if (had.length === has.length) return has.filter((x, k) => x.n !== had[k].n).map((x) => x.seg);
    const pieces: { text: string; seg?: number }[] = [], said = was.text;
    const words = (text: string) => {
      const last = pieces[pieces.length - 1];
      if (last && last.seg === undefined) last.text += text; else if (text) pieces.push({ text });
    };
    now.segments.forEach((s, seg) => {
      if (!live(s)) return;
      const n = s.tag ?? (counted(s) ? s.text : "");
      words(s.text.slice(0, s.text.length - n.length));
      if (n) pieces.push({ text: n, seg });
    });
    // Les mots fixes doivent tous tenir, dans l'ordre, même si un numéro
    // vient d'être ajouté. Jusqu'où chaque pièce peut-elle commencer ?
    const latest: number[] = [];
    let end = said.length;
    latest[pieces.length] = end;
    for (let k = pieces.length - 1; k >= 0; k--) {
      const { text, seg } = pieces[k];
      if (seg === undefined) {
        if (end < text.length) return [];
        end = said.lastIndexOf(text, end - text.length);
        if (end < 0) return [];
      }
      latest[k] = end;
    }

    // Une étape par pièce. Si la suite échoue, on reprend au prochain
    // numéro possible, sans recopier les numéros déjà reconnus.
    const dead = new Set<number>();
    const path: { at: number; next: number; changed?: number }[] = [{ at: 0, next: -1 }];
    while (path.length) {
      const k = path.length - 1, step = path[k], { at } = step;
      if (k === pieces.length) {
        if (at === said.length) return path.flatMap(({ changed }) => changed === undefined ? [] : [changed]);
        path.pop();
        continue;
      }
      const { text, seg } = pieces[k], here = k * (said.length + 1) + at;
      if (step.next < 0) {
        if (dead.has(here)) { path.pop(); continue; }
        step.next = at;
        // Toujours essayer d'abord le texte exact, quelle que soit sa longueur.
        if (at + text.length <= latest[k + 1] && said.startsWith(text, at)) {
          path.push({ at: at + text.length, next: -1 });
          continue;
        }
      }
      if (seg !== undefined) {
        // La pièce suivante doit commencer ici, même si c'est un autre numéro.
        const next = pieces[k + 1], limit = Math.min(at + LONG, latest[k + 1]);
        while (step.next <= limit && (next ? !said.startsWith(next.text, step.next) : step.next < said.length)) step.next++;
        if (step.next <= limit) {
          const to = step.next++;
          path.push({ at: to, next: -1, changed: to > at ? seg : undefined });
          continue;
        }
      }
      dead.add(here);
      path.pop();
    }
    return [];
  }
  /** Ce qu'était dans `was` le paragraphe d'un rang de `now` : le même paraId,
   *  que Word donne et d'autres logiciels non ; sinon celui qui touchait le même
   *  voisin, resté pareil. `root` : le paragraphe d'origine d'une copie décalée. */
  function older(was: readonly Para[], now: readonly Para[], root: (p: object) => object): (k: number) => Para | undefined {
    const key = (p: Para) => `${p.story || ""} ${p.para_id}`;
    const ids = new Map(was.map((p) => [key(p), p])), ranks = new Map(was.map((p, k) => [root(p), k]));
    const rank = (k: number) => now[k] && ranks.get(root(now[k]));
    return (k) => {
      if (now[k].para_id) return ids.get(key(now[k]));
      const up = rank(k - 1), down = rank(k + 1);
      return up !== undefined ? was[up + 1] : down !== undefined ? was[down - 1] : undefined;
    };
  }
  /** « 7 légendes et 12 renvois se numérotent maintenant tout seuls. » */
  function told({ captions, mentions }: DocxNumbered): string {
    const many = (n: number, one: string) => (n ? [`${n} ${one}${n > 1 ? "s" : ""}`] : []);
    const alone = mentions ? "tout seul" : "toute seule", more = captions + mentions > 1;
    return `${[...many(captions, "légende"), ...many(mentions, "renvoi")].join(" et ")} se numérote${more ? "nt" : ""} maintenant ${
      !more ? alone : mentions ? "tout seuls" : "toutes seules"}.`;
  }

  const KINDS: [DocxLegend["kind"], string][] = [["figure", "Figures"], ["table", "Tableaux"], ["equation", "Équations"], ["other", "Autres"]];
  const FORMS: DocxForm[] = ["full", "short", "number", "page", "above"];
  /** Ce que Word propose entre le numéro du chapitre et celui d'une légende. */
  const JOINTS = [".", "-", ":", "–", "—"];
  /** Un numéro et ce qui le suit, comme on les choisit : « Figure 2.1 : ». */
  function sample({ chapter, after }: Pick<DocxLook, "chapter" | "after">, { figure, table }: DocxWords): string {
    const end = { colon: table === "Tableau" ? "\u00a0:" : ":", dot: ".", tab: "\u00a0→", space: "" }[after];
    return `${figure}\u00a0${chapter ? `2${chapter}1` : "1"}${end}`;
  }
  /** Tout ce que peut écrire, au paragraphe `from`, un renvoi à cette légende ; `page` : la sienne, si on la connaît. */
  function ways(m: Model, { at, legend }: DocxCaption, from: number, page: string): Partial<Record<DocxForm, string>> {
    // Une note n'est ni plus haut ni plus bas.
    const aside = at !== from && !m.paragraphs[from]?.story ? { above: at < from ? m.words!.above : m.words!.below } : {};
    return { ...legend.cite, ...(page ? { page: `page\u00a0${page}` } : {}), ...aside };
  }
  /** La forme qu'on a choisie la dernière fois. */
  const LAST = "docxRefForm";
  const LOST = "Ce que cite ce renvoi n'est plus dans le document.";

  function mount(host: CaptionHost) {
    const { paper, esc, plain } = host;
    /** Le signet que cite un morceau de la page. */
    const nameOf = (el: HTMLElement) => el.dataset.refers || (el.dataset.link || "#").slice(1).toLowerCase();
    /** Le paragraphe où il mène ; −1 : nulle part. */
    const homeOf = (el: HTMLElement) => { const m = host.model(); return (m && homes(m).get(nameOf(el))) ?? -1; };
    /** Ce signet a disparu avec ce qu'il désignait. */
    const lost = (name: string) => { const m = host.model(); return !!m && !homes(m).has(name.toLowerCase()); };

    // ---- la liste où choisir ce qu'on cite
    let watch: IntersectionObserver | null = null;
    /** Dessine en petit ce que nomme une légende : son image, son tableau, son équation. */
    function sketch(at: number, box: HTMLElement) {
      const m = host.model()!, k = named(m, at)?.at ?? at, [first, last] = spanOf(m, at);
      const latex = mathIn(m.paragraphs[k])?.latex;
      if (m.paragraphs[at].legend!.kind === "equation" && latex) { void host.math(box, latex).then(() => fit(box)); return true; }
      // Une planche de figures est un tableau : sa première image.
      for (let q = first; q <= last; q++) {
        const s = imageIn(m.paragraphs[q]);
        if (!s) continue;
        const img = document.createElement("img");
        Object.assign(img, { src: host.image(q, s), alt: "", decoding: "async" });
        box.replaceChildren(img);
        return true;
      }
      return false;
    }
    /** Réduit une équation à la place qu'elle a. */
    function fit(box: HTMLElement) {
      const el = box.firstElementChild as HTMLElement | null, r = el?.getBoundingClientRect();
      if (r?.width) el!.style.zoom = String(Math.min(1, (box.clientWidth - 8) / r.width, (box.clientHeight - 8) / r.height));
    }
    /** Remplit la petite fenêtre « Renvoi… », ouverte depuis le paragraphe `from` ; `pick` pose celui qu'on choisit. */
    function choose(box: HTMLElement, from: number, pick: (at: number, form: DocxForm, page: string) => void) {
      const m = host.model()!, all = list(m);
      if (!all.length) {
        box.innerHTML = `<div class="rf-none">Rien à citer : légende une figure ou un tableau d'abord.</div>`;
        box.tabIndex = -1;
        box.focus({ preventScroll: true });
        return;
      }
      box.innerHTML = `<label class="rf-q">${host.icon("search", 14)}<input type="text" role="combobox" aria-expanded="true" aria-controls="refList" aria-label="Chercher une figure, un tableau, une équation" placeholder="Chercher une figure, un tableau, une équation" autocomplete="off" spellcheck="false"></label>
        <div class="rf-l" id="refList" role="listbox" aria-label="Légendes du document"></div>
        <div class="rf-none" hidden>Rien ne correspond.</div>
        <div class="rf-f"><span>Écrire</span><span class="eq-seg" role="radiogroup" aria-label="Forme du renvoi"></span></div>`;
      const field = box.querySelector("input")!, rows = box.querySelector<HTMLElement>(".rf-l")!, none = box.querySelector<HTMLElement>(".rf-none")!;
      const foot = box.querySelector<HTMLElement>(".rf-f")!, seg = foot.querySelector<HTMLElement>(".eq-seg")!;
      type Row = { c: DocxCaption; el: HTMLElement; find: string };
      const drawn = all.map((c): Row => {
        const el = document.createElement("button"), { cite, kind } = c.legend;
        Object.assign(el, { type: "button", className: "rf-r", tabIndex: -1, id: `ref${c.at}` });
        el.setAttribute("role", "option");
        el.innerHTML = `<span class="rf-v">${kind === "table" ? host.icon("table") : ""}</span><span class="rf-w"><b>${esc(cite.short && kind === "equation" ? cite.short : cite.full)}</b><span>${esc(c.words || `page ${host.page(c.at)}`)}</span></span>`;
        return { c, el, find: plain([cite.full, cite.short, cite.number, c.words, kind === "equation" ? m.paragraphs[c.at].text : ""].join(" ")) };
      });
      const heads = KINDS.map(([kind, label]) => {
        const own = drawn.filter((r) => r.c.legend.kind === kind), head = document.createElement("div");
        head.className = "mi-head";
        head.textContent = label;
        if (own.length) rows.append(head, ...own.map((r) => r.el));
        return { head, own };
      });
      // L'ordre qu'on lit, groupe par groupe.
      const order = heads.flatMap((h) => h.own);
      let shown = order, on = drawn[near(all, from)], form = "full" as DocxForm;
      try { form = (localStorage.getItem(LAST) as DocxForm) || form; } catch { /* la forme entière */ }
      // Une légende ne se dessine que lorsqu'on la voit.
      watch?.disconnect();
      watch = new IntersectionObserver((seen) => {
        for (const { target, isIntersecting } of seen) if (isIntersecting) {
          watch!.unobserve(target);
          const r = order.find((x) => x.el === target)!;
          if (host.model() === m) sketch(r.c.at, r.el.querySelector<HTMLElement>(".rf-v")!);
        }
      }, { root: rows, rootMargin: "88px" });
      for (const r of order) watch.observe(r.el);

      const cite = () => ways(m, on.c, from, host.page(on.c.at));
      const formOf = (): DocxForm => (cite()[form] ? form : "full");
      function drawForms() {
        const held = seg.contains(document.activeElement);
        seg.innerHTML = FORMS.filter((f) => cite()[f]).map((f) => `<button type="button" role="radio" data-form="${f}" aria-checked="${f === formOf()}" tabindex="${f === formOf() ? 0 : -1}">${esc(cite()[f]!)}</button>`).join("");
        if (held) seg.querySelector<HTMLElement>('[tabindex="0"]')!.focus();
      }
      function mark(r: Row, scroll = true) {
        on.el.classList.remove("hl");
        on.el.removeAttribute("aria-selected");
        on = r;
        on.el.classList.add("hl");
        on.el.setAttribute("aria-selected", "true");
        field.setAttribute("aria-activedescendant", on.el.id);
        if (scroll) {
          // La première d'un groupe se montre avec son titre.
          const up = on.el.previousElementSibling;
          if (up?.classList.contains("mi-head")) up.scrollIntoView({ block: "nearest" });
          on.el.scrollIntoView({ block: "nearest" });
        }
        drawForms();
      }
      function say(f: DocxForm) {
        form = f;
        try { localStorage.setItem(LAST, f); } catch { /* le temps de cette fenêtre */ }
        drawForms();
      }
      const go = () => { if (shown.length) pick(on.c.at, formOf(), host.page(on.c.at)); };

      field.addEventListener("input", () => {
        const words = plain(field.value).split(/\s+/).filter(Boolean);
        shown = order.filter((r) => words.every((w) => r.find.includes(w)));
        for (const r of order) r.el.hidden = !shown.includes(r);
        for (const h of heads) h.head.hidden = !h.own.some((r) => !r.el.hidden);
        none.hidden = !!shown.length;
        rows.hidden = foot.hidden = !shown.length;
        // Celle dont on a tapé le numéro, sinon la plus proche d'où l'on écrit.
        const exact = shown.filter((r) => words.includes(plain(r.c.legend.number))), best = exact.length ? exact : shown;
        if (best.length) mark(best[near(best.map((r) => r.c), from)]);
      });
      field.addEventListener("keydown", (e) => {
        if (e.isComposing) return;
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (step && shown.length) { e.preventDefault(); mark(shown[(shown.indexOf(on) + step + shown.length) % shown.length]); }
        else if (e.key === "Enter") go();
      });
      seg.addEventListener("keydown", (e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key], own = FORMS.filter((f) => cite()[f]);
        if (step) say(own[(own.indexOf(formOf()) + step + own.length) % own.length]);
        else if (e.key === "Enter") go();
        else return;
        e.preventDefault();
        e.stopPropagation();
      });
      seg.addEventListener("click", (e) => { const f = (e.target as HTMLElement).closest<HTMLElement>("[data-form]")?.dataset.form; if (f) say(f as DocxForm); });
      const rowAt = (e: Event) => order.find((r) => r.el === (e.target as HTMLElement).closest(".rf-r"));
      rows.addEventListener("mousemove", (e) => { const r = rowAt(e); if (r && r !== on) mark(r, false); });
      rows.addEventListener("click", (e) => { const r = rowAt(e); if (r) { mark(r, false); go(); } });
      mark(on);
      field.focus({ preventScroll: true });
    }

    // ---- la carte au survol d'un renvoi, et ⌘ clic qui y mène
    const card = document.createElement("div");
    card.className = "refcard";
    card.setAttribute("role", "tooltip");
    document.body.append(card);
    /** Le renvoi sous le pointeur, et l'attente avant sa carte. */
    let over: HTMLElement | null = null, timer = 0;
    function hide() {
      clearTimeout(timer);
      over?.classList.remove("on");
      over = null;
      card.classList.remove("show");
    }
    /** Le renvoi ou le lien du document sous le pointeur. « Fig. » et les
     *  parenthèses d'une équation sont du texte à côté du numéro : ils en sont. */
    function refAt(e: MouseEvent): HTMLElement | null {
      const el = (e.target as Element).closest?.<HTMLElement>("[data-off]");
      if (!el || !paper.contains(el) || el.dataset.del) return null;
      if (el.matches("[data-refers],[data-link^='#']")) return el;
      for (const chip of [el.nextElementSibling, el.previousElementSibling] as (HTMLElement | null)[]) if (chip?.dataset.refers && beside(chip, el, e)) return chip;
      return null;
    }
    function beside(chip: HTMLElement, el: HTMLElement, e: MouseEvent): boolean {
      const l = host.model()!.paragraphs[homeOf(chip)]?.legend, n = l ? l.number : "", before = chip.previousElementSibling === el;
      if (!n || chip.textContent !== n) return false;
      const flat = (s: string) => s.replace(/\s/g, " ").toLowerCase(), all = flat(el.textContent || "");
      const said = [l!.cite.full, l!.cite.short].map((f) => flat(f?.split(n)[before ? 0 : 1] || "")).find((w) => w && (before ? all.endsWith(w) : all.startsWith(w)));
      let t: Node | null = el;
      while (t && t.nodeType !== 3) t = before ? t.lastChild : t.firstChild;
      const size = (t as Text | null)?.length ?? 0;
      if (!said || size < said.length) return false;
      const r = document.createRange();
      r.setStart(t!, before ? size - said.length : 0);
      r.setEnd(t!, before ? size : said.length);
      return Array.from(r.getClientRects()).some((q) => e.clientX >= q.left && e.clientX <= q.right && e.clientY >= q.top && e.clientY <= q.bottom);
    }
    function show(chip: HTMLElement, x: number, y: number) {
      const m = host.model(), at = homeOf(chip), p = m?.paragraphs[at];
      if (!m || !chip.isConnected) return;
      const l = p?.legend, page = p ? host.page(at) : "";
      if (!p) card.innerHTML = `<p>${LOST}</p>`;
      else {
        const text = l && !(l.kind === "equation" && mathIn(p))
          ? `<b>${host.html(at, 0, l.text)}</b>${host.html(at, l.text)}` : l ? `<b>${esc(l.cite.full)}</b>` : host.html(at);
        card.innerHTML = `<div class="rf-v"></div><p>${text.replace(/\uFFFC/g, "")}</p><div class="rf-p"><span>${page ? `Page ${page}` : ""}</span><span>${host.follow} pour y aller</span></div>`;
        const box = card.querySelector<HTMLElement>(".rf-v")!;
        if (!l || !sketch(at, box)) box.remove();
      }
      // Sous la ligne que touche le pointeur, sinon au-dessus.
      const rects = Array.from(chip.getClientRects()), r = rects.find((q) => y >= q.top && y <= q.bottom && x >= q.left - 48 && x <= q.right + 48) || rects[0];
      if (!r) return;
      const w = card.offsetWidth, h = card.offsetHeight, below = r.bottom + 8;
      card.style.left = `${Math.round(Math.max(8, Math.min(innerWidth - w - 8, r.left)))}px`;
      card.style.top = `${Math.round(below + h <= innerHeight - 8 || r.top - h - 8 < 8 ? below : r.top - h - 8)}px`;
      card.classList.add("show");
    }
    paper.addEventListener("mousemove", (e) => {
      const at = e.buttons || host.busy() ? null : refAt(e);
      // Une ligne de table se montre d'un bloc (docx_toc.ts).
      const chip = at?.dataset.field === "toc" ? null : at;
      if (chip === over) return;
      hide();
      if (!chip) return;
      over = chip;
      chip.classList.add("on");
      // Un lien dit déjà où il mène ; un numéro de page aussi, sauf celui d'une légende.
      const rich = chip.dataset.refers && (chip.dataset.field === "ref" || host.model()!.paragraphs[homeOf(chip)]?.legend);
      if (rich) timer = window.setTimeout(() => show(chip, e.clientX, e.clientY), 350);
    }, { passive: true });
    paper.addEventListener("mouseleave", hide);
    for (const k of ["mousedown", "wheel", "keydown"] as const) window.addEventListener(k, (e) => { if (!(e as KeyboardEvent).metaKey && !(e as KeyboardEvent).ctrlKey) hide(); }, { capture: true, passive: true });
    window.addEventListener("scroll", hide, { capture: true, passive: true });

    /** Mène à ce que cite un renvoi, ou au passage que vise un lien du document. */
    function follow(chip: HTMLElement) {
      const m = host.model()!, at = homeOf(chip);
      hide();
      if (at < 0) { host.status(chip.dataset.refers ? LOST : "Ce lien mène à un passage qui n'est plus dans le document.", true); return; }
      host.show(...spanOf(m, at));
      const l = m.paragraphs[at].legend;
      if (l) flash(at, m.paragraphs[at].segments.findIndex(counted));
    }

    // ---- le numéro d'une légende
    /** Le menu d'un numéro : son mot, sa place, un renvoi à coller ailleurs. */
    function items(idx: number): Item[] {
      const m = host.model()!, l = m.paragraphs[idx].legend!, side = named(m, idx)?.side, at = host.track(idx);
      const set = (op: Op, on: boolean) => { if (!on) host.structural(async () => { await host.send({ ...op, paragraph: host.ref(at()) }); }); };
      const word = (label: string): Item => ({ label, on: label === l.label, run: () => set({ op: "caption_label", label }, label === l.label) });
      const place = (to: DocxSide, label: string, icon: "caption" | "captionUp"): Item => ({ label, icon: host.icon(icon), on: side === to, run: () => set({ op: "caption_side", side: to }, side === to) });
      // Écrit comme il l'est là : « TABLE » propose « FIGURE ».
      const loud = len(l.label) > 1 && l.label === l.label.toUpperCase(), { figure, table, equation } = m.words!;
      const all = [figure, table, equation].map((w) => (loud ? w.toUpperCase() : w));
      return [
        ...(all.includes(l.label) ? all : [l.label, ...all]).map(word),
        ...(side ? [{ label: "", sep: true }, place("above", "Au-dessus", "captionUp"), place("below", "Au-dessous", "caption")] : []),
        { label: "", sep: true },
        { label: "Copier un renvoi", icon: host.icon("refer"), run: () => host.copy(at()) },
        ...(m.captions ? [{ label: "", sep: true }, { label: "Style des légendes…", run: () => host.look(at()) }] : []),
      ];
    }

    // ---- ce que change un geste
    /** Teinte un moment le numéro du morceau `seg`. */
    function flash(idx: number, seg: number) {
      const p = host.model()!.paragraphs[idx], el = host.node(idx), s = p.segments[seg];
      if (!s || !el || !host.awake(el)) return;
      const off = p.segments.slice(0, seg).reduce((n, g) => n + (live(g) ? len(g.text) : 0), 0);
      const chip = el.querySelector<HTMLElement>(`:scope>.chip${s.tag ? ".eq" : ".fld"}[data-off="${off}"]:not([data-del])`);
      if (!chip) return;
      chip.classList.add("renum");
      setTimeout(() => chip.classList.remove("renum"), 1600);
    }
    const seen = new WeakSet<object>();
    /** Le document vient de passer de `prev` à celui d'ici, et la page est redessinée. */
    function after(prev: Model | null) {
      const m = host.model()!, now = homes(m), was = prev && homes(prev);
      hide();
      // Un renvoi perd ce qu'il cite, ou le retrouve (⌘Z), sans avoir changé lui-même.
      if (was) for (const name of new Set([...was.keys(), ...now.keys()])) if (was.has(name) !== now.has(name)) {
        for (const el of Array.from(paper.querySelectorAll(`[data-refers="${CSS.escape(name)}"]`))) el.classList.toggle("lost", !now.has(name));
      }
      const fresh: number[] = [];
      m.paragraphs.forEach((p, k) => {
        const root = host.rootOf(p);
        if (seen.has(root)) return;
        seen.add(root);
        if (p.segments.some(counted)) fresh.push(k);
      });
      if (!prev || !fresh.length || host.locked()) return;
      const old = older(prev.paragraphs, m.paragraphs, host.rootOf);
      for (const k of fresh) {
        const p = old(k);
        if (p) for (const seg of recounted(p, m.paragraphs[k])) flash(k, seg);
      }
    }


    return { choose, refAt, follow, items, lost, after, hide };
  }

  return { named, captioned, spanOf, list, near, tagAt, nextTag, homes, recounted, older, told, JOINTS, sample, ways, mount };
}
export type DocxCaptionsApi = ReturnType<typeof createDocxCaptionsApi>;
export type DocxCaptions = ReturnType<DocxCaptionsApi["mount"]>;

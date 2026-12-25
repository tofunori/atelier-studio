// La référence que cite un lien : son entrée dans la bibliographie, telle
// qu'elle est imprimée, et la fiche qui la montre sous la citation.
(function(root, factory){
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfRefs = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfRefsApi);
function createAtelierPdfRefsApi(root: typeof globalThis){
  type Line = import("./pdf_page").PdfLine;
  type Printed = import("./pdf_page").PdfPrinted;
  type Link = import("./pdf_links").PdfLink;
  type Target = import("./pdf_links").PdfTarget;
  /** `place` : là où l'entrée commence vraiment. */
  type Entry = {text: string; doi: string; place: Target};
  type Item = {ref: string; title: string; authors: string[]; source: string; year: string};

  // ---- reconnaître une entrée ----------------------------------------------------
  /** « cite.marin2019 », « bib12 », « b12 », « CR12 », « pone.0123.ref012 »,
   *  et InDesign, qui y met l'entrée : « Article.indd: 12. Marin, B. … ». */
  const NAME = /^cite\.|^(b|r|cr|ref|bb|bib)[-._]?\d+$|[\d._-](bib|ref|cr)[-._]?\d+$|\.indd:\s*\d{1,3}\.\s*\p{L}/iu;
  const HEADING = /^(\d+\.?\s+)?(references?( and notes| cited| list)?|bibliograph(y|ie)|r[ée]f[ée]rences( bibliographiques| citées)?|(literature|works) cited)\s*:?$/i;
  /** Ce qui suit la bibliographie sans un vrai titre. */
  const AFTER = /^(acknowledge?ments?|remerciements|author contributions|additional information|competing interests|data availability|funding|publisher|supplementary|appendix|annexe|open access)/i;
  const LABEL = /^\[?(\d{1,3})[\].]\s*(?=\S)/;
  /** « Marin, B. », « van den Berg M », « Roy et al. » */
  const SIGNED = /^(\p{Ll}[\p{L}’']* ){0,3}\p{Lu}[\p{L}'’-]+( \p{Lu}?[\p{L}'’-]+){0,2},? (\p{Lu}{1,3}(?![\p{L}\d])|et al|(and|et|&) \p{Lu})/u;
  const YEAR = /(?<!\d)(1[89]|20)\d\d(?!\d)/;
  const isName = (name: string) => NAME.test(name);
  /** Le numéro que porte ce nom ; une clé de LaTeX n'en est pas un. */
  const numberOf = (name: string) => /^cite\./.test(name) ? NaN : Number(/\.indd:\s*(\d+)|(\d+)$/.exec(name)?.slice(1).find(Boolean) ?? NaN);
  const isHeading = (text: string) => HEADING.test(text.trim());
  const labelOf = (line: Line) => Number(LABEL.exec(line.text.trim())?.[1] ?? NaN);
  const opens = (text: string) => LABEL.test(text.trim()) || SIGNED.test(text.trim());

  /** La ligne qui ouvre l'entrée visée dans une colonne. La destination tombe
   *  un peu au-dessus, souvent sur la fin de l'entrée d'avant, en retrait. */
  function startIn(column: readonly Line[], y: number): Line | null {
    const near = column.filter(line => line.y0 > y - 2 && line.y0 - y < 3 * line.size);
    const margin = Math.min(...near.map(line => line.x0));
    return near.filter(line => line.x0 < margin + 3).sort((a, b) => a.y0 - b.y0)[0] ?? null;
  }
  /** Les entrées d'une page : la ligne qui ouvre chacune. Une destination sans
   *  abscisse ne dit pas sa colonne ; l'ordre des numéros la donne, puisque la
   *  hauteur remonte quand on passe à la suivante. */
  function startsOf(printed: Printed, lines: readonly Line[], places: readonly Target[]): Map<string, Line> {
    const {width, height} = printed.viewport, starts = new Map<string, Line>();
    const columns = [...new Set(lines.map(line => line.column))].map(column => lines.filter(line => line.column === column)).filter(column => column.length > 2);
    if (!columns.length) return starts;
    const edge = (column: readonly Line[]) => column[0].column.x0;
    const blind = places.filter(place => place.x === null).sort((a, b) => numberOf(a.name) - numberOf(b.name) || a.y - b.y), turns: number[] = [];
    blind.forEach((place, i) => turns.push(i && place.y < blind[i - 1].y ? turns[i - 1] + 1 : turns[i - 1] ?? 0));
    const from = (first: number) => blind.map((place, i) => columns[first + turns[i]] && startIn(columns[first + turns[i]], place.y * height));
    const fit = columns.map((_, first) => from(first)).map(found => ({found, score: found.filter(line => line && opens(line.text)).length}));
    const best = fit.reduce((a, b) => b.score > a.score ? b : a);
    blind.forEach((place, i) => { if (best.found[i]) starts.set(place.name, best.found[i]!); });
    for (const place of places) if (place.x !== null) {
      const x = place.x * width, column = columns.reduce((a, b) => Math.abs(edge(b) - x) < Math.abs(edge(a) - x) ? b : a);
      const line = startIn(column, place.y * height);
      if (line) starts.set(place.name, line);
    }
    // une liste numérotée le dit mieux que des hauteurs, parfois fausses dans le fichier
    for (const {name} of places) {
      const line = lines.find(line => labelOf(line) === numberOf(name));
      if (line) starts.set(name, line);
    }
    return starts;
  }

  /** Les lignes de l'entrée qui ouvre `lines`. Elle finit à l'arrivée d'un
   *  autre lien, au numéro suivant, au retour à la marge, à un blanc, sinon à la phrase
   *  finie que suit un nouveau nom. */
  function entryLines(lines: readonly Line[], arrivals: ReadonlySet<Line>): Line[] {
    const [first] = lines, label = labelOf(first), inset = (line: Line) => line.x0 - line.column.x0 - (first.x0 - first.column.x0);
    const hanging = lines.slice(1, 8).some(line => inset(line) > 3);
    const out = [first];
    for (const line of lines.slice(1, 16)) {
      const before = out[out.length - 1], apart = line.column === before.column && line.y0 - before.y1 > 2.5 * first.size;
      if (apart || arrivals.has(line) || line.size > first.size + .8 || isHeading(line.text) || AFTER.test(line.text)) break;
      if (label ? labelOf(line) === label + 1 : hanging ? inset(line) < 2 : /[.\d)]$/.test(before.text.trim()) && opens(line.text)) break;
      out.push(line);
    }
    return out;
  }
  /** Les boutons que des éditeurs impriment au bout de chaque entrée. */
  const SERVICES = /(\s+(View Article|Article|ADS|CAS|PubMed(\/NCBI| Central)?|Google Scholar|MathSciNet|MATH|Crossref|Web of Science))+\s*$/;
  /** Une seule ligne : césures recollées, adresses coupées rejointes. */
  function textOf(lines: readonly Line[]): string {
    return lines.map(line => line.text.replace(/[\u200b\ufeff\u00ad]/g, "").replace(/\s+/g, " ").trim()).reduce((text, next) => {
      const address = /(10\.\d{4,9}\/|https?:\/\/)\S*[^\s.,;)]$/.test(text) && !/^\p{Lu}\p{Ll}/u.test(next);
      if (address) return text + next;
      return /\p{L}-$/u.test(text) && /^\p{Ll}/u.test(next) ? text.slice(0, -1) + next : text + " " + next;
    }).replace(SERVICES, "");
  }
  function doiIn(text: string): string {
    let plain = text;
    try { plain = decodeURIComponent(text); } catch { /* un « % » qui n'en code pas un */ }
    return /10\.\d{4,9}\/[^\s"<>]+/.exec(plain)?.[0].replace(/[.,;:)\]]+$/, "") ?? "";
  }

  type Pages = {
    printed(page: number): Promise<Printed | null>;
    links(page: number): Promise<Link[]>;
    /** Où mènent les destinations nommées de cette page. */
    arrivals(page: number): Promise<Target[]>;
  };
  /** Une bibliographie plus longue que cela n'est pas celle d'un article. */
  const REACH = 40;
  function createFinder(pages: Pages){
    const {linesOf, bodyOf, lineAt, lineBoxes} = root.AtelierPdfPage;
    async function read(page: number){
      const printed = await pages.printed(page);
      if (!printed) return null;
      const lines = bodyOf(printed, linesOf(printed));
      return {printed, lines, starts: startsOf(printed, lines, (await pages.arrivals(page)).filter(place => isName(place.name)))};
    }
    /** Sous un titre « References », sur cette page ou une page d'avant. */
    async function listed(page: number, first: Line): Promise<boolean> {
      for (let n = page; n > Math.max(0, page - REACH); n--) {
        const lines = (await read(n))?.lines ?? [], before = n === page ? lines.slice(0, lines.indexOf(first)) : lines;
        if (before.some(line => isHeading(line.text))) return true;
      }
      return false;
    }
    /** L'entrée où mène ce lien, ou rien : une figure, une section, un doute. */
    async function entryAt(target: Target): Promise<Entry | null> {
      const here = await read(target.page), named = isName(target.name);
      const first = here && (here.starts.get(target.name) || lineAt(here.printed, here.lines, target));
      if (!first) return null;
      // un nom ne suffit pas : certains ramènent de l'entrée au texte
      const open = opens(first.text);
      if (!named && !open || !(await listed(target.page, first)) && !(named && open)) return null;
      const lines = here.lines.slice(here.lines.indexOf(first)), sheets = [here];
      // l'entrée peut finir en haut de la page suivante
      const next = lines.length < 16 ? await read(target.page + 1) : null;
      if (next) { sheets.push(next); lines.push(...next.lines); }
      const arrivals = new Set(sheets.flatMap(({starts}) => [...starts.values()]).filter(line => line !== first));
      const entry = entryLines(lines, arrivals), text = textOf(entry);
      if (!(named && open) && !YEAR.test(text)) return null;
      const {width, height} = here.printed.viewport;
      return {text, doi: await linked(entry, sheets) || doiIn(text), place: {...target, y: first.y0 / height, x: first.x0 / width}};
    }
    /** Le DOI d'un lien posé sur l'entrée : entier même si la ligne le coupe. */
    async function linked(entry: readonly Line[], sheets: readonly {printed: Printed}[]): Promise<string> {
      for (const {printed} of sheets) {
        const rows = entry.filter(line => line.page === printed.n).flatMap(line => lineBoxes(printed, line));
        for (const {url, boxes} of rows.length ? await pages.links(printed.n) : []) {
          const doi = url ? doiIn(url) : "";
          if (doi && boxes.some(([x, y, w, h]) => rows.some(row => x + w / 2 > row[0] && x + w / 2 < row[0] + row[2] && y + h / 2 > row[1] && y + h / 2 < row[1] + row[3]))) return doi;
        }
      }
      return "";
    }
    return {entryAt};
  }

  // ---- la fiche ------------------------------------------------------------------
  type Desk = {
    /** L'app, pour ouvrir ou citer ; seul, le lecteur n'a que le DOI. */
    app: boolean;
    find(entry: Entry): Promise<Item | null>;
    act(action: "open" | "cite", ref: string): void;
    visit(url: string): void;
    jump(target: Target): void;
  };
  function byline({authors, source, year}: Item): string {
    const [one, two] = authors;
    return [authors.length > 2 ? `${one} et al.` : two ? `${one} et ${two}` : one, source, year].filter(Boolean).join(" · ");
  }
  function createCard(desk: Desk){
    /** Au-delà, on montre l'entrée imprimée sans attendre Zotero. */
    const PATIENCE = 150, EDGE = 8, GAP = 8;
    const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
    let close = () => {}, turn = 0;
    function part(kind: string, text: string): HTMLElement {
      const line = document.createElement("p");
      line.className = kind; line.textContent = text;
      return line;
    }
    function content(entry: Entry, item: Item | null): HTMLElement[] {
      const head = document.createElement("div"), acts = document.createElement("div");
      head.className = "ref-head"; acts.className = "ref-acts";
      if (item) {
        const title = part("ref-title", item.title), mine = part("ref-mine", "Dans ta bibliothèque");
        title.title = item.title; mine.insertAdjacentHTML("afterbegin", CHECK);
        head.append(title, part("ref-by", byline(item)), mine);
      } else head.append(part("ref-text", entry.text));
      const act = (label: string, run: () => void) => {
        const button = document.createElement("button");
        button.type = "button"; button.textContent = label;
        button.onclick = () => { close(); run(); };
        acts.append(button);
      };
      if (item && desk.app) { act("Ouvrir", () => desk.act("open", item.ref)); act("Citer", () => desk.act("cite", item.ref)); }
      if (!item && entry.doi) act("Ouvrir le DOI", () => desk.visit("https://doi.org/" + encodeURI(entry.doi)));
      act("Aller à la référence", () => desk.jump(entry.place));
      return [head, acts];
    }
    /** Sous la citation, ou au-dessus s'il n'y a pas la place. */
    function lay(card: HTMLElement, link: DOMRect){
      const below = link.bottom + GAP, foot = document.querySelector<HTMLElement>(".pdf-foot")?.offsetHeight || 0;
      card.style.left = Math.round(Math.max(EDGE, Math.min(link.left - 12, innerWidth - card.offsetWidth - 2 * EDGE))) + "px";
      card.style.top = Math.round(Math.max(EDGE, below + card.offsetHeight <= innerHeight - foot - EDGE ? below : link.top - GAP - card.offsetHeight)) + "px";
    }
    async function show(link: HTMLElement, entry: Entry){
      close();
      const mine = ++turn, found = desk.find(entry).catch(() => null);
      const early = await Promise.race([found, new Promise<null>(done => setTimeout(done, PATIENCE, null))]);
      if (mine !== turn) return;
      const at = link.getBoundingClientRect(), page = link.closest<HTMLElement>(".pg"), width = page?.offsetWidth;
      const card = document.createElement("div");
      card.id = "refCard"; card.tabIndex = -1;
      card.setAttribute("role", "dialog"); card.setAttribute("aria-label", "Référence citée");
      card.append(...content(entry, early));
      const away = (event: Event) => { if (!card.contains(event.target as Node)) close(); };
      const gone = () => close();
      const escape = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault(); event.stopPropagation();
        close(); link.focus({preventScroll: true});
      };
      // zoom, volet ouvert : la page change de taille, la citation n'est plus là
      const resized = page && typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (page.offsetWidth !== width) close(); }) : null;
      close = () => {
        close = () => {}; turn++;
        document.removeEventListener("mousedown", away, true);
        document.removeEventListener("scroll", away, true);
        document.removeEventListener("keydown", escape, true);
        window.removeEventListener("resize", gone); resized?.disconnect();
        link.classList.remove("is-open");
        card.remove();
      };
      document.addEventListener("mousedown", away, true);
      document.addEventListener("scroll", away, true);
      document.addEventListener("keydown", escape, true);
      window.addEventListener("resize", gone);
      if (page) resized?.observe(page);
      link.classList.add("is-open");
      document.body.append(card);
      lay(card, at);
      card.focus({preventScroll: true});
      const item = early || await found;
      if (item && item !== early && card.isConnected) { card.replaceChildren(...content(entry, item)); lay(card, at); }
    }
    return {show};
  }
  return {isName, isHeading, opens, startsOf, entryLines, textOf, doiIn, byline, createFinder, createCard};
}
export type AtelierPdfRefsApi = ReturnType<typeof createAtelierPdfRefsApi>;

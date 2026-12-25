// Les liens d'une page : ceux que le PDF déclare, et les adresses imprimées
// qu'il a oubliées. Chacun est un vrai lien posé dans la couche texte : il naît
// et disparaît avec elle, et un glisser qui y commence choisit du texte.
(function(root, factory){
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfLinks = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfLinksApi);
function createAtelierPdfLinksApi(root: typeof globalThis){
  type Box = import("./pdf_page").PdfBox;
  type Printed = import("./pdf_page").PdfPrinted;
  /** Où mène un lien interne ; `name` : le nom de la destination, s'il y en a un. */
  type Target = {page: number; y: number; x: number | null; name: string};
  type Link = {boxes: Box[]; title: string; url?: string; target?: Target};

  /** Le web seulement : un document ne lance ni fichier ni programme. */
  function webAddress(value: unknown): string | null {
    try {
      const url = new URL(String(value));
      return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
    } catch { return null; }
  }
  /** L'adresse comme on la lit : « doi.org/10.5194/tc-15-1 ». */
  function shortAddress(url: string){
    const short = url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
    let plain = short;
    try { plain = decodeURI(short); } catch { /* laissée telle quelle */ }
    return plain.length > 72 ? plain.slice(0, 71) + "…" : plain;
  }

  const ADDRESS = /(?:https?:\/\/|www\.)[^\s<>"“”«»]+|(?<![\w/.])(?:doi:\s*)?(10\.\d{4,9}\/[^\s<>"“”«»]+)/gi;
  /** Sans la ponctuation de la phrase ; « (99)00168-5 » garde ses parenthèses. */
  function withoutPunctuation(text: string){
    for (;;) {
      const last = text.slice(-1), opened = {")": "(", "]": "[", "}": "{"}[last];
      if (!(/[.,;:!?'’*]/.test(last) || (opened && text.split(last).length > text.split(opened).length))) return text;
      text = text.slice(0, -1);
    }
  }
  /** Les adresses d'une ligne. `open` : la ligne va jusqu'à la marge, et une
   *  adresse qui la finit peut continuer dessous : on ne la suit pas. */
  function addressesIn(text: string, open: boolean){
    const found: {from: number; to: number; url: string}[] = [];
    for (const match of text.matchAll(ADDRESS)) {
      const whole = withoutPunctuation(match[0]), after = match[0].slice(whole.length);
      const doi = match[1] && withoutPunctuation(match[1]);
      const ends = !text.slice(match.index + match[0].length).trim();
      if (/[/\-_=&?%]$/.test(whole) && ends) continue;
      if (open && ends && !/[),;\]]/.test(after)) continue;
      const url = webAddress(doi ? "https://doi.org/" + doi : /^www/i.test(whole) ? "https://" + whole : whole);
      if (!url || !/^[^.]+\..*[a-z]{2,}$/i.test(new URL(url).hostname)) continue;
      // un DOI sans sa fin ne mène nulle part
      if (/^https?:\/\/(dx\.)?doi\.org(\/(10\.\d*)?\/?)?$/i.test(url)) continue;
      found.push({from: match.index, to: match.index + whole.length, url});
    }
    return found;
  }
  function printedAddresses(printed: Printed): Link[] {
    const page = root.AtelierPdfPage;
    return page.linesOf(printed).flatMap((line, index, lines) => {
      if (!/10\.\d{4}|https?:|www\./i.test(line.text)) return [];
      // un pied de page, seul sur sa ligne, n'a pas de suite
      const next = lines[index + 1], before = lines[index - 1], alone = 2.5 * line.size;
      const ends = next ? next.base - line.base > alone : !!before && line.base - before.base > alone;
      return addressesIn(line.text, !ends && line.x1 > line.column.x1 - 1.5 * line.size).map(({from, to, url}) =>
        ({boxes: page.lineBoxes(printed, line, from, to), url, title: shortAddress(url)}));
    });
  }

  const middleIn = (box: Box, [x, y, w, h]: Box) => box[0] + box[2] / 2 >= x && box[0] + box[2] / 2 <= x + w && box[1] + box[3] / 2 >= y && box[1] + box[3] / 2 <= y + h;
  /** Tous les liens d'une page, ceux du PDF d'abord. `resolve` rend la place
   *  d'une destination, `null` si elle n'existe pas : pas de lien mort. */
  async function linksOf(printed: Printed, annotations: any[], resolve: (dest: unknown) => Promise<Target | null>): Promise<Link[]> {
    const page = root.AtelierPdfPage;
    const declared = await Promise.all(annotations.map(async (raw): Promise<Link | null> => {
      if (raw.subtype !== "Link") return null;
      const quads: number[] = raw.quadPoints ? [...raw.quadPoints] : [], rects: number[][] = [];
      for (let at = 0; at + 8 <= quads.length; at += 8) {
        const xs = [0, 2, 4, 6].map(k => quads[at + k]), ys = [1, 3, 5, 7].map(k => quads[at + k]);
        rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
      }
      const boxes = (rects.length > 1 ? rects : [raw.rect]).map(rect => page.rectBox(printed.viewport, rect)).filter((box): box is Box => !!box);
      if (!boxes.length) return null;
      const url = raw.url ? webAddress(raw.url) : null;
      if (url) return {boxes, url, title: shortAddress(url)};
      const target = raw.dest ? await resolve(raw.dest) : null;
      return target && {boxes, target, title: "Page " + target.page};
    }));
    const links = declared.filter((link): link is Link => !!link), taken = links.flatMap(link => link.boxes);
    return links.concat(printedAddresses(printed).filter(link => link.boxes.length && !link.boxes.some(box => taken.some(one => middleIn(box, one)))));
  }

  type Host = {
    /** Les liens d'une page, prêts ou à venir. */
    links(page: number): Promise<Link[]>;
    /** La page, si son texte est là. */
    sheet(page: number): HTMLElement | null;
    follow(link: Link, element: HTMLElement): void;
    /** Un tremblement du clic a pu choisir une lettre : on la lâche. */
    release(): void;
  };
  /** Pose les liens des pages affichées, chaque page dans son calque, et suit celui qu'on choisit. */
  function attach(pages: HTMLElement, host: Host){
    const known = new WeakMap<Element, Link>();
    async function lay(page: number){
      const links = await host.links(page).catch(() => [] as Link[]), sheet = host.sheet(page);
      if (!links.length || !sheet || sheet.querySelector(".pdf-links")) return;
      const layer = document.createElement("div");
      layer.className = "pdf-links";
      let last = "";
      layer.append(...links.flatMap(link => link.boxes.map((box, part) => {
        const element = document.createElement("a"), to = link.url || JSON.stringify(link.target);
        element.className = "pdf-link";
        element.setAttribute("role", "link");
        element.title = link.title;
        element.setAttribute("aria-label", link.title);
        // un lien coupé en deux lignes ne compte qu'une fois au clavier
        element.tabIndex = part || to === last ? -1 : 0;
        last = to;
        ["left", "top", "width", "height"].forEach((side, index) => { element.style.setProperty(side, box[index] * 100 + "%"); });
        known.set(element, link);
        return element;
      })));
      sheet.append(layer);
    }
    let down = {x: 0, y: 0};
    pages.addEventListener("pointerdown", event => { down = {x: event.clientX, y: event.clientY}; }, {capture: true, passive: true});
    const linkOf = (event: Event) => (event.target as Element).closest<HTMLElement>(".pdf-link");
    pages.addEventListener("click", event => {
      const element = linkOf(event), link = element && known.get(element);
      if (!link || event.shiftKey || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) return;
      host.release();
      host.follow(link, element!);
    });
    pages.addEventListener("keydown", event => {
      const element = linkOf(event), link = element && known.get(element);
      if (!link || event.key !== "Enter" || event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      host.follow(link, element!);
    });
    return {lay};
  }

  return {webAddress, shortAddress, addressesIn, linksOf, attach};
}
export type AtelierPdfLinksApi = ReturnType<typeof createAtelierPdfLinksApi>;
export type PdfLink = Awaited<ReturnType<AtelierPdfLinksApi["linksOf"]>>[number];
export type PdfTarget = NonNullable<PdfLink["target"]>;

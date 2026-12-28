// Le contenu des deux menus de la barre : « Affichage » (ce que l'on règle de
// la page) et « ⋯ » (ce que l'on fait du PDF). L'ouverture est à pdf_menu.ts.
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfViewApi);
function createAtelierPdfViewApi(){
  type Parts = Extract<Parameters<import('./pdf_menu').AtelierPdfMenuApi["open"]>[1], readonly unknown[]>;
  type Paper = "white" | "cream" | "dark";
  type Fit = import('./pdf_zoom').PdfFit;
  /** Le texte de la colonne, en mode lecture. */
  type TextState = {
    size: number; least: number; most: number; resize(by: 1 | -1): void;
    width: string; lh: string; font: string;
    set(what: "width" | "lh" | "font", value: string): void;
  };
  type PageState = {
    paper: Paper; setPaper(paper: Paper): void;
    /** `null` après un zoom à la main : aucun des trois n'est coché. */
    fit: Fit | null; setFit(fit: Fit): void;
    /** Présent en mode lecture : on y règle le texte, il n'y a plus de page. */
    text: TextState | null; read(): void;
    stripes: boolean; setStripes(on: boolean): void;
  };
  const PAPERS: [Paper, string][] = [["white", "Blanc"], ["cream", "Crème"], ["dark", "Sombre"]];
  const FITS: [Fit, string, string][] = [["width", "Largeur de la page", " (⌘0)"], ["text", "Largeur du texte", ""], ["page", "Page entière", " (⌘9)"]];

  /** Trois carreaux à la couleur du papier ; un seul arrêt du clavier, gauche et droite les parcourent. */
  function papers(now: Paper, choose: (paper: Paper) => void){
    const group = document.createElement("div");
    group.className = "pdf-papers"; group.dataset.across = "";
    group.setAttribute("role", "group"); group.setAttribute("aria-label", "Papier");
    group.append(...PAPERS.map(([paper, name]) => {
      const tile = document.createElement("button"), sheet = document.createElement("i");
      tile.type = "button"; tile.tabIndex = -1; tile.dataset.paper = paper;
      tile.setAttribute("role", "menuitemradio"); tile.setAttribute("aria-checked", String(paper === now)); tile.setAttribute("aria-label", name);
      sheet.textContent = "Aa"; sheet.setAttribute("aria-hidden", "true");
      tile.append(sheet, name);
      tile.onclick = () => choose(paper);
      return tile;
    }));
    return group;
  }
  const SETS: ["width" | "lh" | "font", string, [string, string, string][]][] = [
    ["width", "Largeur", [["65ch", "65", "65 caractères par ligne"], ["80ch", "80", "80 caractères par ligne"], ["100ch", "100", "100 caractères par ligne"]]],
    ["lh", "Interligne", [["1.4", "1,4", "Interligne 1,4"], ["1.6", "1,6", "Interligne 1,6"], ["1.8", "1,8", "Interligne 1,8"]]],
    ["font", "Police", [["sans", "Sans", "Sans empattement"], ["serif", "Serif", "À empattements"]]],
  ];
  /** Un nom à gauche, ses valeurs à droite ; un seul arrêt du clavier. */
  function setting(name: string, items: Element[]){
    const row = document.createElement("div"), label = document.createElement("span"), group = document.createElement("span");
    row.className = "pdf-setting"; row.dataset.across = ""; row.setAttribute("role", "group"); row.setAttribute("aria-label", name);
    label.className = "mi-name"; label.textContent = name; label.setAttribute("aria-hidden", "true");
    group.append(...items); row.append(label, group);
    return row;
  }
  function choice(text: string, title: string, run: () => void, on?: boolean){
    const button = document.createElement("button");
    button.type = "button"; button.tabIndex = -1; button.textContent = text; button.title = title; button.setAttribute("aria-label", title);
    button.setAttribute("role", on === undefined ? "menuitem" : "menuitemradio");
    if (on !== undefined) button.setAttribute("aria-checked", String(on));
    button.onclick = run;
    return button;
  }
  function settings(state: TextState, again: () => void): Parts {
    const size = document.createElement("output"); size.textContent = String(state.size);
    const less = choice("−", "Texte plus petit (⌘−)", () => { state.resize(-1); again(); }), more = choice("+", "Texte plus grand (⌘+)", () => { state.resize(1); again(); });
    less.disabled = state.size <= state.least; more.disabled = state.size >= state.most;
    return [{title: "Texte"}, {part: setting("Taille", [less, size, more])},
      ...SETS.map(([what, name, values]) => ({part: setting(name, values.map(([value, text, title]) => choice(text, title, () => { state.set(what, value); again(); }, state[what] === value)))}))];
  }
  /** « Affichage », devant les pages. `again` : le menu se redessine, on règle en regardant la page. */
  function page(state: PageState, again: () => void): Parts {
    if (state.text) return [...settings(state.text, again), {label: "Mode lecture", tip: "Quitter le mode lecture (R)", on: true, sep: true, run: state.read}];
    return [
      {title: "Papier"}, {part: papers(state.paper, paper => { state.setPaper(paper); again(); })},
      {title: "Ajuster"}, ...FITS.map(([fit, label, key]) => ({label, tip: key && label + key, on: fit === state.fit, stay: true, run: () => state.setFit(fit)})),
      {label: "Mode lecture", tip: "Mode lecture (R)", on: false, sep: true, run: state.read},
      {label: "Bandes de codage", on: state.stripes, run: () => state.setStripes(!state.stripes)},
    ];
  }
  type Act = {label: string; icon: Element; run(): void; on?: boolean; disabled?: boolean};
  /** Un outil de la barre, et s'il en est parti faute de place. */
  type Tool = Act & {hidden: boolean};
  type MoreState = {
    /** Souligner et Barrer, Note et Zone de texte, puis Zone et Gomme : ce que la barre étroite ne montre plus. */
    pens: Tool[]; place: Tool[]; stamps: Act[]; marks: Tool[];
    seen: number; copyable: number;
    step(by: 1 | -1): void; copy(): void;
    /** Absent hors de la bibliothèque Zotero. */
    reveal?(): void;
  };
  const UP = '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>', DOWN = '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
    COPY = '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    OUT = '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>';
  /** « ⋯ » : d'abord les outils que la barre n'a plus la place de montrer. */
  function more(state: MoreState): Parts {
    const hidden = (tools: Tool[]) => tools.filter(tool => tool.hidden);
    const pens = hidden(state.pens), place = hidden(state.place);
    const parts: Parts[number][] = [...pens, ...place.map((row, i) => ({...row, sep: !i && pens.length > 0}))];
    if (place.length) parts.push({title: "Tampons"}, ...state.stamps);
    for (const group of [hidden(state.marks), [
      {label: "Annotation précédente", icon: UP, disabled: !state.seen, run: () => state.step(-1)},
      {label: "Annotation suivante", icon: DOWN, disabled: !state.seen, run: () => state.step(1)},
    ], [
      {label: "Copier les annotations", icon: COPY, disabled: !state.copyable, run: state.copy},
      ...(state.reveal ? [{label: "Montrer dans Zotero", icon: OUT, run: state.reveal}] : []),
    ]]) parts.push(...group.map((row, i) => ({...row, sep: !i && parts.length > 0})));
    return parts;
  }
  return {page, more};
}
export type AtelierPdfViewApi = ReturnType<typeof createAtelierPdfViewApi>;

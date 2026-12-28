// Generated from gallery/src/browser/pdf_view.ts; edit the TypeScript source.
// Le contenu des deux menus de la barre : « Affichage » (ce que l'on règle de
// la page) et « ⋯ » (ce que l'on fait du PDF). L'ouverture est à pdf_menu.ts.
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfViewApi);
function createAtelierPdfViewApi(){



  /** Le texte de la colonne, en mode lecture. */













  const PAPERS                    = [["white", "Blanc"], ["cream", "Crème"], ["dark", "Sombre"]];
  const FITS                          = [["width", "Largeur de la page", " (⌘0)"], ["text", "Largeur du texte", ""], ["page", "Page entière", " (⌘9)"]];

  /** Trois carreaux à la couleur du papier ; un seul arrêt du clavier, gauche et droite les parcourent. */
  function papers(now       , choose                        ){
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
  const SETS                                                                  = [
    ["width", "Largeur", [["65ch", "65", "65 caractères par ligne"], ["80ch", "80", "80 caractères par ligne"], ["100ch", "100", "100 caractères par ligne"]]],
    ["lh", "Interligne", [["1.4", "1,4", "Interligne 1,4"], ["1.6", "1,6", "Interligne 1,6"], ["1.8", "1,8", "Interligne 1,8"]]],
    ["font", "Police", [["sans", "Sans", "Sans empattement"], ["serif", "Serif", "À empattements"]]],
  ];
  /** Un nom à gauche, ses valeurs à droite ; un seul arrêt du clavier. */
  function setting(name        , items           ){
    const row = document.createElement("div"), label = document.createElement("span"), group = document.createElement("span");
    row.className = "pdf-setting"; row.dataset.across = ""; row.setAttribute("role", "group"); row.setAttribute("aria-label", name);
    label.className = "mi-name"; label.textContent = name; label.setAttribute("aria-hidden", "true");
    group.append(...items); row.append(label, group);
    return row;
  }
  function choice(text        , title        , run            , on          ){
    const button = document.createElement("button");
    button.type = "button"; button.tabIndex = -1; button.textContent = text; button.title = title; button.setAttribute("aria-label", title);
    button.setAttribute("role", on === undefined ? "menuitem" : "menuitemradio");
    if (on !== undefined) button.setAttribute("aria-checked", String(on));
    button.onclick = run;
    return button;
  }
  function settings(state           , again            )        {
    const size = document.createElement("output"); size.textContent = String(state.size);
    const less = choice("−", "Texte plus petit (⌘−)", () => { state.resize(-1); again(); }), more = choice("+", "Texte plus grand (⌘+)", () => { state.resize(1); again(); });
    less.disabled = state.size <= state.least; more.disabled = state.size >= state.most;
    return [{title: "Texte"}, {part: setting("Taille", [less, size, more])},
      ...SETS.map(([what, name, values]) => ({part: setting(name, values.map(([value, text, title]) => choice(text, title, () => { state.set(what, value); again(); }, state[what] === value)))}))];
  }
  /** « Affichage », devant les pages. `again` : le menu se redessine, on règle en regardant la page. */
  function page(state           , again            )        {
    if (state.text) return [...settings(state.text, again), {label: "Mode lecture", tip: "Quitter le mode lecture (R)", on: true, sep: true, run: state.read}];
    return [
      {title: "Papier"}, {part: papers(state.paper, paper => { state.setPaper(paper); again(); })},
      {title: "Ajuster"}, ...FITS.map(([fit, label, key]) => ({label, tip: key && label + key, on: fit === state.fit, stay: true, run: () => state.setFit(fit)})),
      {label: "Mode lecture", tip: "Mode lecture (R)", on: false, sep: true, run: state.read},
      {label: "Bandes de codage", on: state.stripes, run: () => state.setStripes(!state.stripes)},
    ];
  }

  /** Un outil de la barre, et s'il en est parti faute de place. */









  const UP = '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>', DOWN = '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
    COPY = '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    OUT = '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>';
  /** « ⋯ » : d'abord les outils que la barre n'a plus la place de montrer. */
  function more(state           )        {
    const hidden = (tools        ) => tools.filter(tool => tool.hidden);
    const pens = hidden(state.pens), place = hidden(state.place);
    const parts                  = [...pens, ...place.map((row, i) => ({...row, sep: !i && pens.length > 0}))];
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

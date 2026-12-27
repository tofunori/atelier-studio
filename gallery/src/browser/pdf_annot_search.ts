// Retrouver ses passages : quels documents la liste montre (celui-ci, ce
// projet, toute la bibliothèque), et chercher dans leurs mots et leurs notes
// avec les mêmes lettres pliées que la recherche du lecteur (pdf_find.ts).
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfAnnotSearch = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfAnnotSearchApi);
function createAtelierPdfAnnotSearchApi(){
  type Scope = "doc" | "project" | "lib";
  type Annot = {text?: unknown; note?: unknown; memo?: unknown; thread?: unknown};
  type Store = Record<string, unknown>;
  type Index = ReturnType<typeof AtelierPdfFind.createIndex>;

  /** Ce que la portée se dit, et ce que son champ propose. */
  const SCOPES: Record<Scope, {label: string; ask: string}> = {
    doc: {label: "Ce document", ask: "Chercher dans ce document"},
    project: {label: "Ce projet", ask: "Chercher dans ce projet"},
    lib: {label: "Toute ma bibliothèque", ask: "Chercher dans ma bibliothèque"},
  };
  /** Un article de Zotero vit dans la bibliothèque ; le reste, dans le projet. */
  const isShared = (rel: string) => rel.startsWith("zotero/");
  /** Le store garde aussi les notes des .tex, des .md, des cahiers, et des
   *  repères (`pdf-embedded:…`) : seuls les PDF ont des passages à montrer. */
  const isPdf = (rel: string) => /\.pdf$/i.test(rel) && !/^[a-z]+(-[a-z]+)+:/.test(rel);
  /** Les documents annotés de la portée. L'ouvert y est toujours, dans son état
   *  vivant (`mine`) : le store lu une fois retarde sur lui. */
  function documents<A>(scope: Scope, store: Store | null, open: {rel: string; mine: A[]}): {rel: string; annots: A[]}[] {
    if (scope === "doc") return [{rel: open.rel, annots: open.mine}];
    const within = (rel: string) => scope === "lib" || !isShared(rel);
    return [
      ...(open.rel && within(open.rel) ? [{rel: open.rel, annots: open.mine}] : []),
      ...Object.entries(store || {}).filter(([rel, annots]) => rel !== open.rel && within(rel) && isPdf(rel) && Array.isArray(annots) && annots.length)
        .map(([rel, annots]) => ({rel, annots: annots as A[]})),
    ];
  }

  const wordsOf = (annot: Annot) => [annot.text, annot.note, annot.memo,
    ...(Array.isArray(annot.thread) ? annot.thread.map(message => message?.text) : [])].filter((words): words is string => typeof words === "string" && !!words);
  const read = new WeakMap<object, {words: string; indexes: Index[]}>();
  /** Les lettres d'une annotation, pliées une fois tant que ses mots ne changent pas. */
  function indexesOf(annot: Annot){
    const all = wordsOf(annot), words = all.join("\n"), known = read.get(annot);
    if (known?.words === words) return known.indexes;
    const indexes = all.map(one => AtelierPdfFind.createIndex([one]));
    read.set(annot, {words, indexes});
    return indexes;
  }
  const has = (indexes: readonly Index[], term: string) => indexes.some(index => AtelierPdfFind.matches(index, term).length > 0);
  /** Ce qui répond à la recherche dans une annotation : l'expression si elle y
   *  est, sinon chacun de ses mots s'ils y sont tous. Vide : rien. */
  function answers(annot: Annot, query: string): string[] {
    const asked = query.trim();
    if (!asked) return [];
    const indexes = indexesOf(annot);
    if (has(indexes, asked)) return [asked];
    const terms = [...new Set(asked.split(/\s+/))];
    return terms.length > 1 && terms.every(term => has(indexes, term)) ? terms : [];
  }
  /** Où se lisent ces mots dans `words`, dans l'ordre et sans se chevaucher. */
  function spans(words: string, terms: readonly string[]): [number, number][] {
    const index = AtelierPdfFind.createIndex([words]), found: [number, number][] = [];
    for (const [from, to] of terms.flatMap(term => AtelierPdfFind.matches(index, term).map(({from, to}): [number, number] => [from, to])).sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
      const last = found[found.length - 1];
      if (last && from <= last[1]) last[1] = Math.max(last[1], to); else found.push([from, to]);
    }
    return found;
  }
  /** Un passage n'a que trois lignes : trouvé plus loin, il commence un peu avant le mot. */
  function excerpt(words: string, terms: readonly string[], room = 90){
    const first = terms.length ? spans(words, terms)[0] : null;
    if (!first || first[1] <= room) return words;
    const near = Math.max(0, first[0] - Math.round(room / 3)), cut = words.indexOf(" ", near);
    return "\u2026\u00a0" + words.slice(cut >= 0 && cut < first[0] ? cut + 1 : near);
  }
  /** Surligne ces mots dans les textes de `box`. */
  function paint(box: Element, terms: readonly string[]){
    if (!terms.length) return;
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT), texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);
    for (const text of texts) for (const [from, to] of spans(text.data, terms).reverse()) {
      const mark = document.createElement("mark"), word = text.splitText(from);
      word.splitText(to - from);
      word.replaceWith(mark); mark.append(word);
    }
  }

  return {SCOPES, isShared, isPdf, documents, answers, excerpt, paint};
}
export type AtelierPdfAnnotSearchApi = ReturnType<typeof createAtelierPdfAnnotSearchApi>;
export type AnnotScope = keyof AtelierPdfAnnotSearchApi["SCOPES"];

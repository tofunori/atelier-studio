// Ce que montre le volet du lecteur : le filtre de ses annotations, leurs
// rangées, et les flèches qui passent de l'une à l'autre.
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfPaneList = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfPaneListApi);
function createAtelierPdfPaneListApi(){
  /** Un instantané partagé entre les deux vues du volet. Une requête déjà
   * résolue peut encore livrer son JSON après abandon ou réouverture. */
  function createLibrary<T>(read: (signal: AbortSignal) => Promise<T>, changed: () => void){
    let value: T | null = null, failed = false, generation = 0;
    let current: AbortController | null = null;
    function release(){
      generation++;
      current?.abort();
      current = null;
      value = null;
      failed = false;
    }
    async function load(force = false){
      if (!force && (current || value !== null || failed)) return;
      generation++;
      current?.abort();
      const request = current = new AbortController();
      failed = false;
      try {
        const data = await read(request.signal);
        if (current !== request) return;
        value = data;
      } catch {
        if (current !== request) return;
        value = null;
        failed = true;
      }
      current = null;
      changed();
    }
    return {release, load, get value(){ return value; }, get failed(){ return failed; }, get generation(){ return generation; }};
  }

  /** Ce qu'on peut choisir au filtre : le sens d'une couleur, un tampon, un code. */
  type Choice = {key: string; kind: "color" | "stamp" | "code"; label: string; icon(): string | Element};

  /** Couleurs et tampons disent la marque, les codes disent le thème : une
   *  annotation passe si elle a l'une des marques choisies et l'un des codes choisis. */
  function createFilter(){
    const on = new Map<string, Choice>();
    const asked = (code: boolean) => [...on.values()].filter(choice => (choice.kind === "code") === code);
    return {
      on: () => on.size > 0,
      clear: () => on.clear(),
      passes: (keys: readonly string[]) => [asked(false), asked(true)].every(choices => !choices.length || choices.some(choice => keys.includes(choice.key))),
      /** Les rangées du menu : ce qui est présent, avec son compte ; ce qui est choisi y reste. */
      rows(choices: readonly Choice[], counts: ReadonlyMap<string, number>, changed: () => void){
        const present = choices.filter(choice => counts.get(choice.key) || on.has(choice.key));
        for (const key of [...on.keys()]) if (!choices.some(choice => choice.key === key)) on.delete(key);
        return [
          ...present.map((choice, index) => ({
            label: choice.label, icon: choice.icon(), note: String(counts.get(choice.key) || 0), on: on.has(choice.key), stay: true,
            sep: index > 0 && present[index - 1].kind !== choice.kind,
            run: () => { if (!on.delete(choice.key)) on.set(choice.key, choice); changed(); },
          })),
          {label: "Tout afficher", sep: true, disabled: !on.size, stay: true, run: () => { on.clear(); changed(); }},
        ];
      },
    };
  }
  const count = (n: number) => n.toLocaleString("fr-CA");
  /** « 8 », ou « 3 sur 8 » quand le filtre ou la recherche en cache ; sur
   *  plusieurs documents, « 6 dans 3 documents ». */
  const countText = (shown: number, all: number, documents?: number) => documents ? count(shown) + " dans " + count(documents) + (documents > 1 ? " documents" : " document")
    : shown === all ? count(all) : count(shown) + " sur " + count(all);

  /** Tracés de 24 (lucide), un par geste. */
  const ICONS = {
    note: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
    reply: '<path d="M20 20v-7a4 4 0 0 0-4-4H4"/><path d="M9 14 4 9l5-5"/>',
    chat: '<path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/><path d="M12 8v6"/><path d="M9 11h6"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    trash: '<path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    tag: '<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><path d="M7.5 7.5h.01"/>',
    remove: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  };
  const icon = (path: string) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + "</svg>";
  type Act = {label: string; icon: string; run(): unknown; danger?: boolean};
  type Words = {text: string; title?: string; edit?(): void};
  /** Un message du fil ; `field` : sa saisie en cours, à sa place. */
  type Message = Words & {who: string; field?: Element};
  type Item = {
    id: string;
    /** Sa teinte : une classe `note-c-…`, ou la couleur d'un tampon. */
    tint: string;
    active?: boolean;
    /** Le numéro de sa pastille, dans la marge de la page. */
    number?: number;
    /** Réglé : une ligne suffit. */
    done?: string;
    /** Un tampon : sa pastille et son nom. */
    stamp?: {dot: Element; label: string};
    /** Le passage, et s'il est de la main du lecteur plutôt que de l'article. */
    quote?: string; own?: boolean;
    image?: string;
    /** Ce qu'on en a écrit. */
    notes: readonly Words[];
    /** Le fil sous la note. */
    talk?: readonly Message[];
    /** D'où ça vient, en atténué : Claude, Zotero, page, codes. */
    source: readonly {text: string; title?: string; cls?: string}[];
    /** La saisie en cours, à la place de ce qu'elle remplace. */
    field?: Element;
    /** Les outils d'un commentaire ouvert. */
    tools?: Element;
    acts: readonly Act[];
    open(): void;
  };
  const el = (cls: string, text = "", tag = "div") => { const node = document.createElement(tag); node.className = cls; node.textContent = text; return node; };
  /** Un nombre ne se sépare pas de son signe, ni un mot de sa ponctuation. */
  const typeset = (text: string) => text.replace(/\s+/g, " ").trim().replace(/ (?=[%:;!?»])/g, "\u00a0").replace(/« /g, "«\u00a0");

  /** Une annotation dans la liste. Ses gestes flottent dans l'intervalle qui la
   *  sépare de la rangée d'avant : ils ne couvrent ni ne déplacent rien. */
  function rowOf(item: Item): HTMLElement {
    const row = el("it" + (item.active ? " on" : ""));
    row.dataset.aid = item.id; row.tabIndex = -1; row.setAttribute("role", "listitem");
    if (item.active) row.setAttribute("aria-current", "true");
    if (item.tint.startsWith("note-c-")) row.classList.add(item.tint); else row.style.setProperty("--tint", item.tint);
    /** Des mots qu'un clic modifie sur place. */
    const writable = (line: HTMLElement, words: Words) => {
      if (words.title) line.title = words.title;
      if (words.edit) { line.classList.add("mine"); line.onclick = event => { event.stopPropagation(); words.edit!(); }; }
      return line;
    };
    if (item.done !== undefined) { row.classList.add("done"); row.append(el("dn", item.done)); }
    else {
      if (item.stamp) { const tag = el("stamp-tag"); tag.append(item.stamp.dot, item.stamp.label); row.append(tag); }
      if (item.image) { const box = el("thumb"), image = document.createElement("img"); image.src = item.image; image.alt = ""; box.append(image); row.append(box); }
      if (item.quote) row.append(el("q" + (item.own ? " own" : ""), item.own ? item.quote : typeset(item.quote)));
      for (const note of item.notes) row.append(writable(el("memo", note.text), note));
      // le numéro se dessine : le texte de la rangée reste celui de la note
      if (item.number) { const said = row.querySelector<HTMLElement>(".memo,.q.own"); if (said) said.dataset.n = String(item.number); }
      for (const message of item.talk || []) {
        if (message.field) { row.append(message.field); continue; }
        const line = el("say");
        line.append(el("who", message.who, "span"), " " + message.text);
        row.append(writable(line, message));
      }
    }
    if (item.field) row.append(item.field);
    if (item.source.length && item.done === undefined) {
      const line = el("src");
      item.source.forEach((part, index) => { const word = el(part.cls || "", part.text, "span"); if (part.title) word.title = part.title; line.append(index ? " · " : "", word); });
      row.append(line);
    }
    if (item.tools) { row.classList.add("open"); row.append(item.tools); }
    const acts = el("acts");
    for (const act of item.acts) {
      const button = document.createElement("button");
      button.type = "button"; button.className = "act" + (act.danger ? " danger" : ""); button.title = act.label; button.setAttribute("aria-label", act.label); button.innerHTML = icon(act.icon);
      button.onclick = event => { event.stopPropagation(); act.run(); };
      acts.append(button);
    }
    if (item.acts.length) row.append(acts);
    row.onclick = event => { if (!item.tools?.contains(event.target as Node)) item.open(); };
    row.oncontextmenu = event => {
      if ((event.target as Element).closest("textarea") || !item.acts.length) return;
      event.preventDefault();
      globalThis.AtelierPdfMenu.open({x: event.clientX, y: event.clientY}, item.acts.map((act, index) => ({...act, sep: !!act.danger && index > 0})), {label: "Annotation"});
    };
    return row;
  }

  /** Met `row` dans la vue de `box`, sans jamais faire défiler la page. */
  function reveal(box: HTMLElement, row: HTMLElement, room = 8){
    const view = box.getBoundingClientRect(), spot = row.getBoundingClientRect();
    if (spot.top - room < view.top) box.scrollTop = Math.round(box.scrollTop + spot.top - view.top - room);
    else if (spot.bottom + room > view.bottom) box.scrollTop = Math.round(box.scrollTop + Math.min(spot.bottom - view.bottom + room, spot.top - view.top - room));
  }

  /** Une liste n'a qu'un arrêt de tabulation ; les flèches y passent d'une
   *  rangée à l'autre, `columns` à la fois de haut en bas dans une grille. */
  function arrows(box: HTMLElement, selector: string, options: {columns?(): number; room?: number} = {}){
    const rows = () => [...box.querySelectorAll<HTMLElement>(selector)];
    /** L'arrêt : la rangée du clavier, sinon l'active, sinon la première. */
    function settle(keep?: HTMLElement | null){
      const all = rows(), stop = (keep && all.includes(keep) ? keep : null) || all.find(row => row.hasAttribute("aria-current")) || all[0];
      for (const row of all) row.tabIndex = row === stop ? 0 : -1;
    }
    box.addEventListener("focusin", event => { const row = (event.target as Element).closest<HTMLElement>(selector); if (row) settle(row); });
    box.addEventListener("keydown", event => {
      const row = event.target as HTMLElement;
      if (!row.matches(selector) || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const wide = options.columns?.() || 1, all = rows(), at = all.indexOf(row);
      const step = ({ArrowDown: wide, ArrowUp: -wide, Home: -at, End: all.length - 1 - at, ...(wide > 1 ? {ArrowRight: 1, ArrowLeft: -1} : {})} as Record<string, number>)[event.key];
      if (step !== undefined) {
        event.preventDefault(); event.stopPropagation();
        const next = all[at + step];
        if (next) { settle(next); next.focus({preventScroll: true}); reveal(box, next, options.room); }
      } else if ((event.key === "Enter" || event.key === " ") && row.tagName !== "BUTTON") { event.preventDefault(); event.stopPropagation(); row.click(); }
    });
    return {settle};
  }

  return {createLibrary, createFilter, countText, rowOf, reveal, arrows, ICONS};
}
export type AtelierPdfPaneListApi = ReturnType<typeof createAtelierPdfPaneListApi>;

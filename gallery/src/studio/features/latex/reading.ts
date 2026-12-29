import type {StudioEditor, StudioPosition} from "../../core/editor_contract";
import {findAnnotationRange} from "./annotations";
import {createProseSelection} from "./prose_selection";
import {formulaFonts} from "./formula_fonts";
import {escapeHtml} from "./reading_commands";
import {createReadingPlace} from "./reading_place";
import {renderLatexReadingBlocks} from "./reading_render";
import {boxOf, createReadingRest, isResting} from "./reading_rest";
import {createReadingCuts} from "./reading_cuts";
import {createReadingWords} from "./reading_words";
import {citationLines, createReferenceText} from "./reference_text";

export interface KatexRenderer {
  renderToString(source: string, options: Record<string, unknown>): string;
}

export interface ReadingContext {
  citations?: Record<string, ReadingCitation>;
  references?: Record<string, string>;
  /** La page de chaque étiquette, et le titre sous lequel elle est. */
  places?: Record<string, {page: string; title: string}>;
  referenceTargets?: Record<string, {path: string; line: number; external?: boolean}>;
  macros?: Record<string, string>;
  /** Environnements déclarés par \newtheorem, et le nom qu'ils impriment. */
  environments?: Record<string, string>;
  /** Dossiers d'où résoudre \includegraphics (racine compilée, fichier ouvert). */
  imageBases?: string[];
  /** Ceux que le document nomme lui-même (\graphicspath). */
  imageFolders?: string[];
  /** Jusqu'où les titres sont numérotés, quand le document le dit (secnumdepth). */
  sectionDepth?: number;
  /** Le texte des .tex et des .bib du document, par chemin, dans l'ordre où LaTeX
   *  les lit. */
  files?: ReadonlyMap<string, string>;
}

export interface ReadingCitation {
  label: string;
  title: string;
  /** Le titre tel que le .bib l'écrit, formules et italiques comprises. */
  source?: string;
  url?: string;
  /** Noms courts (« Ren et al. ») et année, pour \citet : « Ren et al. (2021) ». */
  names?: string;
  year?: string;
  /** Fiche de citation : auteurs complets, revue. */
  authors?: string;
  venue?: string;
  doi?: string;
}

/** Un écart à montrer dans la prose : `at`, sa place dans le texte lu. */
export interface ReadingMark {kind: string; line: number; at: number; text: string}

export interface LatexReadingOptions {
  getContext?(): ReadingContext;
  openPdfAtLine?(line: number, target?: {path: string; line: number; external?: boolean}): void;
  getEditor(): StudioEditor | null;
  right: HTMLElement;
  splitButton: HTMLElement;
  popPdfButton?: HTMLElement | null;
  setPdfVisible(visible: boolean): void;
  revealLine(editor: StudioEditor, line: number): void;
  /** Prose sélectionnée en vue Lecture, déjà ramenée à ses positions source :
   *  l'hôte y branche la même pastille que dans l'éditeur (commenter, envoyer
   *  au chat). Absent = pas de sélection annotable en Lecture. */
  onProseSelection?(selection: {
    text: string;
    from: StudioPosition;
    to: StudioPosition;
    anchor: {box: DOMRect; caret: {left: number; top: number; bottom: number}};
  }): void;
  /** Appelé quand la sélection de prose disparaît, pour retirer la pastille. */
  onProseSelectionCleared?(): void;
  /** La pastille est-elle affichée ? Quand la page se redessine sous la
   *  sélection elle suit ; celle qu'on a refermée ne revient pas. */
  hasProsePill?(): boolean;
  /** Annotations du fichier (texte source + couleur) : la Lecture les surligne
   *  dans la prose rendue. Absent = pas de surlignage. */
  getAnnotations?(): readonly {id?:string; text: string; from: StudioPosition; color?: string;kind?:string;number?:number}[];
  /** La note qu'on est en train d'écrire : son passage reste allumé quand la
   *  prose est refaite sous elle. */
  getDraft?(): {text: string; from: StudioPosition} | null;
  onAnnotationClick?(id:string, anchor:{left:number;top:number;bottom:number}):void;
  /** Un paragraphe édité sur place vient d'être appliqué au buffer : l'hôte
   *  déclenche sa sauvegarde habituelle. Absent = pas d'édition en Lecture. */
  onBlockEdited?(): void;
  /** Le rendu de la prose vient d'être (re)construit — marques du diff
   *  comprises. Le rail de marge s'y raccroche pour se repeindre. */
  onRendered?(): void;
  katex: KatexRenderer;
  document?: Document;
  window?: Window;
  storage?: Pick<Storage, "getItem" | "setItem">;
}

export interface LatexReadingController {
  bind(): void;
  render(): void;
  setRead(enabled: boolean): void;
  syncMode(): void;
  isReading(): boolean;
  /** Amène la vue Lecture sur la ligne SOURCE demandée (plan du document).
   *  Rend false hors vue Lecture : l'appelant retombe alors sur l'éditeur. */
  revealSourceLine(line: number): boolean;
  /** Navigation ⌥↓/⌥↑ d'une comparaison : révèle le bloc du changement et
   *  affiche un compteur transitoire (la barre d'état est masquée en Lecture). */
  revealChange(line: number, index: number, total: number): boolean;
  /** Lignes de source (à partir de 0) que la Lecture montre en ce moment ;
   *  null hors vue Lecture. */
  shownLines(): {from: number; to: number} | null;
  /** Marques du diff en termes de SOURCE, publiées par le moteur de
   *  comparaison. Liste vide = comparaison fermée, la prose redevient calme. */
  setDiffMarks(marks: readonly ReadingMark[], text: string): void;
  /** Redessine les surlignages d'annotations (appelé quand le jeu change). */
  refreshAnnotations(): void;
}

/** Chaque bloc porte lui-même ses blancs (latex_studio.css). Celui d'une équation
 *  en tête ou en fin sortait du bloc pour se fondre dans celui du voisin : il
 *  passe de l'équation au bloc. */
function keepsItsMargins(block: HTMLElement): void {
  if (!block.childElementCount && !block.textContent?.trim()) { block.textContent = ""; return; }
  const holders = block.matches("ul, ol") ? [block.firstElementChild, block.lastElementChild] : [block, block];
  for (const [side, name] of [["firstChild", "eq-first"], ["lastChild", "eq-last"]] as const) {
    const next = side === "firstChild" ? "nextSibling" : "previousSibling";
    let node = holders[side === "firstChild" ? 0 : 1]?.[side] ?? null;
    while (node?.nodeType === 3 && !node.textContent?.trim()) node = node[next];
    const element = node?.nodeType === 1 ? node as Element : null;
    const equation = element?.matches(".tex-eq") ? element.firstElementChild : element;
    if (!equation?.matches(".katex-display")) continue;
    equation.classList.add(name); block.classList.add(name);
  }
}

export function createLatexReadingController(options: LatexReadingOptions): LatexReadingController {
  const doc = options.document || document;
  const win = options.window || window;
  const storage = options.storage || win.localStorage;
  const reading = doc.createElement("div");
  reading.id = "texread";
  options.right.appendChild(reading);
  // Notes en marge et pastilles, chacune dans son calque, après la prose : en
  // poser une à côté des blocs refaisait le style de tous les suivants.
  const [noteLayer, badgeLayer] = [doc.createElement("div"), doc.createElement("div")];
  reading.append(noteLayer, badgeLayer);

  // ---- taille de police de la Lecture --------------------------------------
  // Le cache local donne la valeur au premier rendu ; la vérité vient de
  // `/state` (piège n°1 : le localStorage du WebView ne survit pas au
  // redémarrage de l'app), comme texAutoRewrap.
  const FS_MIN = 13, FS_MAX = 24, FS_DEFAULT = 15;
  const FS_KEY = "texReadFontSize";
  const clampFs = (value: unknown): number => {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? Math.max(FS_MIN, Math.min(FS_MAX, Math.round(numeric))) : FS_DEFAULT;
  };
  let fontSize = clampFs(storage.getItem(FS_KEY) ?? FS_DEFAULT);
  const fsControl = doc.createElement("span");
  fsControl.id = "texreadFs";
  const fsMinus = doc.createElement("button");
  fsMinus.textContent = "−";
  fsMinus.title = "Réduire le texte";
  fsMinus.setAttribute("aria-label", "Réduire la taille du texte");
  const fsValue = doc.createElement("span");
  fsValue.className = "fs-val";
  const fsPlus = doc.createElement("button");
  fsPlus.textContent = "+";
  fsPlus.title = "Agrandir le texte";
  fsPlus.setAttribute("aria-label", "Agrandir la taille du texte");
  fsControl.append(fsMinus, fsValue, fsPlus);
  options.right.appendChild(fsControl);
  const applyFontSize = (): void => {
    reading.style.setProperty("--texread-fs", `${fontSize}px`);
    fsValue.textContent = String(fontSize);
    fsMinus.disabled = fontSize <= FS_MIN;
    fsPlus.disabled = fontSize >= FS_MAX;
  };
  // Le serveur fusionne /state par clé : on n'envoie QUE le réglage. Relire
  // puis renvoyer tout l'état écrasait les notes et favoris posés entre-temps
  // par la galerie, et un GET raté (`{}`) effaçait tout. Envois sérialisés
  // pour que le dernier clic gagne.
  let persistChain: Promise<unknown> = Promise.resolve();
  const persistState = (key: string, value: unknown): void => {
    persistChain = persistChain
      .then(() => win.fetch("/state", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({[key]: value}),
      }))
      .catch(() => { /* le réglage vaut pour la session en cours */ });
  };
  const setFontSize = (next: number): void => {
    fontSize = clampFs(next);
    reshape(applyFontSize);
    storage.setItem(FS_KEY, String(fontSize));
    persistState(FS_KEY, fontSize);
  };
  fsMinus.onclick = () => setFontSize(fontSize - 1);
  fsPlus.onclick = () => setFontSize(fontSize + 1);
  applyFontSize();

  // ---- largeur du texte : colonne (défaut) ou pleine largeur ---------------
  // La colonne plafonne à 96ch puis se centre ; la pleine largeur suit le
  // panneau. Même persistance que la taille (cache local + /state).
  const WIDTH_KEY = "texReadWidth";
  const WIDTHS: ReadonlyArray<{name: string; label: string; icon: string}> = [
    {name: "column", label: "Colonne de lecture",
      icon: '<path d="M6 3v10M10 3v10"/><rect x="2.5" y="3" width="11" height="10" rx="1.5" stroke-opacity=".45"/>'},
    {name: "full", label: "Pleine largeur",
      icon: '<rect x="2.5" y="3" width="11" height="10" rx="1.5" stroke-opacity=".45"/><path d="M4.8 8h6.4M6.3 6.5 4.8 8l1.5 1.5M9.7 6.5 11.2 8 9.7 9.5"/>'},
  ];
  const widthNames = new Set(WIDTHS.map((width) => width.name));
  let readWidth = widthNames.has(storage.getItem(WIDTH_KEY) || "") ? storage.getItem(WIDTH_KEY) as string : "column";
  const widthButtons: HTMLButtonElement[] = [];
  const applyWidth = (): void => {
    options.right.dataset.trWidth = readWidth;
    widthButtons.forEach((button) => {
      const on = button.dataset.width === readWidth;
      button.classList.toggle("on", on);
      button.setAttribute("aria-pressed", String(on));
    });
  };
  const setWidth = (name: string): void => {
    readWidth = widthNames.has(name) ? name : "column";
    reshape(applyWidth);
    storage.setItem(WIDTH_KEY, readWidth);
    persistState(WIDTH_KEY, readWidth);
  };
  const widthSep = doc.createElement("span");
  widthSep.className = "fs-sep";
  fsControl.appendChild(widthSep);
  for (const width of WIDTHS) {
    const button = doc.createElement("button");
    button.className = "tr-width";
    button.dataset.width = width.name;
    button.title = width.label;
    button.setAttribute("aria-label", width.label);
    button.innerHTML = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${width.icon}</svg>`;
    button.onclick = () => setWidth(width.name);
    widthButtons.push(button);
    fsControl.appendChild(button);
  }
  applyWidth();

  // ---- fond de lecture : fond de l'app (défaut), sépia ---------------------
  // Le fond de l'app suit le thème (clair ou sombre) : sa pastille lit la même
  // variable que la Lecture au lieu d'un noir figé. L'ancien « sombre » (dark)
  // encore stocké retombe sur le fond de l'app.
  const THEME_KEY = "texReadTheme";
  const THEMES: ReadonlyArray<{name: string; swatch: string; label: string}> = [
    {name: "chat", swatch: "var(--surface-app, var(--bg))", label: "Fond de l'app (défaut)"},
    {name: "sepia", swatch: "#efe7d4", label: "Fond sépia"},
  ];
  const themeNames = new Set(THEMES.map((theme) => theme.name));
  let readTheme = themeNames.has(storage.getItem(THEME_KEY) || "") ? storage.getItem(THEME_KEY) as string : "chat";
  const themeButtons: HTMLButtonElement[] = [];
  const applyTheme = (): void => {
    options.right.dataset.trTheme = readTheme;
    themeButtons.forEach((button) => button.classList.toggle("on", button.dataset.theme === readTheme));
  };
  const setTheme = (name: string): void => {
    readTheme = themeNames.has(name) ? name : "chat";
    applyTheme();
    storage.setItem(THEME_KEY, readTheme);
    persistState(THEME_KEY, readTheme);
  };
  const fsSep = doc.createElement("span");
  fsSep.className = "fs-sep";
  fsControl.appendChild(fsSep);
  for (const theme of THEMES) {
    const button = doc.createElement("button");
    button.className = "tr-sw";
    button.dataset.theme = theme.name;
    button.style.background = theme.swatch;
    button.title = theme.label;
    button.setAttribute("aria-label", theme.label);
    button.onclick = () => setTheme(theme.name);
    themeButtons.push(button);
    fsControl.appendChild(button);
  }
  applyTheme();

  void win.fetch("/state")
    .then((response) => response.json() as Promise<Record<string, unknown>>)
    .then((state) => {
      if (!state || typeof state !== "object") return;
      if (state[FS_KEY] !== undefined) {
        fontSize = clampFs(state[FS_KEY]);
        storage.setItem(FS_KEY, String(fontSize));
        reshape(applyFontSize);
      }
      if (themeNames.has(String(state[THEME_KEY] || ""))) {
        readTheme = String(state[THEME_KEY]);
        storage.setItem(THEME_KEY, readTheme);
        applyTheme();
      }
      if (widthNames.has(String(state[WIDTH_KEY] || ""))) {
        readWidth = String(state[WIDTH_KEY]);
        storage.setItem(WIDTH_KEY, readWidth);
        reshape(applyWidth);
      }
    })
    .catch(() => { /* serveur muet : le cache local fait foi */ });
  // Lucide SVGs share the toolbar's stroke weight and optical sizing.
  const readButton = doc.createElement("button");
  readButton.id = "readBtn";
  readButton.title = "Vue Lecture — prose rendue (KaTeX), sans le code";
  readButton.setAttribute("aria-label", "Vue Lecture");
  readButton.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-eye" aria-hidden="true" focusable="false"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"></path><circle cx="12" cy="12" r="3"></circle></svg>';
  const editButton = doc.createElement("button");
  editButton.id = "editBtn";
  editButton.title = "Éditeur seul";
  editButton.setAttribute("aria-label", "Éditeur seul");
  editButton.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-file-code-corner" aria-hidden="true" focusable="false"><path d="M4 12.15V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2h-3.35"></path><path d="M14 2v5a1 1 0 0 0 1 1h5"></path><path d="m5 16-3 3 3 3"></path><path d="m9 22 3-3-3-3"></path></svg>';
  options.splitButton.title = "Vue scindée éditeur + PDF";
  options.splitButton.setAttribute("aria-label", "Vue scindée éditeur et PDF");
  options.splitButton.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-columns2 lucide-columns-2" aria-hidden="true" focusable="false"><rect width="18" height="18" x="3" y="3" rx="2"></rect><path d="M12 3v18"></path></svg>';
  const segment = doc.createElement("span");
  segment.className = "modeseg doc-seg";
  options.splitButton.parentNode?.insertBefore(segment, options.splitButton);
  segment.appendChild(editButton);
  segment.appendChild(options.splitButton);
  segment.appendChild(readButton);
  for (const [button, label] of [[editButton, "Source"], [options.splitButton, "PDF"], [readButton, "Lire"]] as const) {
    const caption = doc.createElement("span"); caption.className = "mode-label"; caption.textContent = label; button.appendChild(caption);
  }
  let enabled = false;
  let frame = 0;
  let bound = false;
  // Elles refont la mise en page de toute la prose : dès que la page est calme.
  win.setTimeout(() => void formulaFonts(doc, win), 1500);

  let renderedBlocks: Array<{html: string; signature: string; node: HTMLElement}> = [];
  let lineIndex: Array<{line: number; node: HTMLElement}> = [];
  let lastSource: string | null = null;
  let lastContext = "";
  /** Ligne vers laquelle la Lecture défile en ce moment, et ce qui l'en sépare.
   *  La main sur la page l'arrête. */
  let heading: {line: number; block: HTMLElement; left: number; nearing: boolean; strayed: boolean} | null = null;
  for (const gesture of ["wheel", "pointerdown"]) options.right.addEventListener(gesture, () => { heading = null; }, {passive: true});
  const leftTo = (block: HTMLElement): number => Math.abs(block.getBoundingClientRect().top - options.right.getBoundingClientRect().top);
  /** En route, on ne fait que s'approcher : sinon, autre chose a déplacé la page.
   *  Un défilement précédent, lui, court encore une image ou deux : il ne compte
   *  pas tant qu'on n'a pas commencé à s'approcher. */
  const isHeading = (): boolean => {
    if (!heading) return false;
    const left = leftTo(heading.block);
    heading.strayed ||= heading.nearing && left > heading.left + 1;
    heading.nearing ||= left < heading.left;
    heading.left = left;
    return !heading.strayed;
  };
  options.right.addEventListener("scroll", isHeading, {passive: true});
  const place = createReadingPlace({prose: reading, pane: options.right, getEditor: options.getEditor, blocks: () => lineIndex, attend: (block) => rest.around(block)});
  /** Les blocs qui ont une place dans la page, dans l'ordre. */
  let page: HTMLElement[] = [];
  const words = createReadingWords({blocks: () => page, source: () => lastSource ?? "", declared: () => options.getContext?.()});
  const rest = createReadingRest({
    prose: reading, pane: options.right, window: win,
    blocks: () => page, isReading: () => enabled, busy: () => prose.choosing(),
    prepare: (block) => loadImages(block),
    settle: () => { place.settle(); },
    onShown: () => { applyAnnotationHighlights(); layoutSideNotes(); },
    onDone: () => { applyAnnotationHighlights(); layoutSideNotes(); options.onRendered?.(); },
  });
  /** La dernière forme de la page : la fenêtre, le panneau, la colonne et sa police. */
  let shape = {inner: 0, pane: 0, column: 0, size: fontSize};
  /** La page change de forme. Hors de l'écran, elle se rendort d'abord : tout
   *  remettre en page figeait la fenêtre. La hauteur d'un texte suit le carré de
   *  sa police, et l'inverse de sa largeur. */
  const reshape = (change?: () => void): void => {
    const {inner, pane, column, size} = shape, room = pane + win.innerWidth - inner, capped = column < pane - 1;
    if (enabled && column && (change || !capped || room < column)) {
      const widest = readWidth === "full" ? Infinity : capped ? column * fontSize / size : 36 * fontSize;
      rest.lieDown((fontSize / size) ** 2 * column / Math.min(room, widest));
    }
    change?.();
    if (!enabled) return;
    place.settle(); rest.near();
  };
  win.addEventListener("resize", () => reshape());
  /** Le PDF et la Lecture se partagent le même panneau : où en était le PDF. */
  let pdfTop = 0;
  const blockSignature = (html: string): string => html.replace(/data-(?:line(?:-end)?|pdf-line)="\d+"/g, 'data-anchor=""');
  const blockFrom = (html: string): HTMLElement => {
    const template = doc.createElement("template"); template.innerHTML = html;
    const block = template.content.firstElementChild as HTMLElement;
    keepsItsMargins(block);
    return block;
  };
  /** Rend les blocs, et ceux dont le texte a été réécrit sur place. */
  const updateBlocks = (htmlBlocks: string[], source: string): ReadonlySet<HTMLElement> => {
    const reusable = new Map<string, typeof renderedBlocks>();
    for (const block of renderedBlocks) {
      if (block.node.classList.contains("editing")) continue;
      const list = reusable.get(block.signature) || []; list.push(block); reusable.set(block.signature, list);
    }
    const next: typeof renderedBlocks = [];
    for (const html of htmlBlocks) {
      const signature = blockSignature(html);
      const previous = reusable.get(signature)?.shift();
      let node: HTMLElement;
      if (previous) {
        node = previous.node;
        if (previous.html !== html) {
          // Only source anchors changed. Reuse prose and its selection ranges.
          const anchors = [...html.matchAll(/data-(line(?:-end)?|pdf-line)="(\d+)"/g)];
          let at = 0;
          for (const element of [node, ...node.querySelectorAll<HTMLElement>("[data-line], [data-line-end], [data-pdf-line]")]) {
            for (const attribute of ["line", "line-end", "pdf-line"]) {
              if (!element.hasAttribute(`data-${attribute}`)) continue;
              const anchor = anchors[at++];
              if (anchor) element.setAttribute(`data-${attribute}`, anchor[2]!);
            }
          }
        }
      } else node = blockFrom(html);
      next.push({html, signature, node});
    }
    const keep = new Set(next.map(block => block.node)), rewritten = new Set<HTMLElement>();
    // Un paragraphe retouché garde sa place dans la page et change de texte : le
    // retirer pour en poser un autre dérangeait tous les suivants.
    const ranks = new Map(renderedBlocks.map(({node}, rank) => [node, rank]));
    let after = -1;
    for (const block of next) {
      const rank = ranks.get(block.node);
      if (rank !== undefined) { after = rank; continue; }
      const old = renderedBlocks[after + 1]?.node;
      if (!old || keep.has(old) || old.tagName !== block.node.tagName) continue;
      rest.forget(old);
      for (const {name} of [...old.attributes]) if (!block.node.hasAttribute(name)) old.removeAttribute(name);
      for (const {name, value} of [...block.node.attributes]) old.setAttribute(name, value);
      old.replaceChildren(...block.node.childNodes);
      block.node = old; keep.add(old); rewritten.add(old);
      after += 1;
    }
    // Retirer d'abord : un bloc intact ne quitte jamais la page. Pour un seul
    // paragraphe réécrit, tous les suivants étaient retirés puis reposés, et une
    // sélection posée dans l'un d'eux en choisissait alors des dizaines.
    for (const block of renderedBlocks) if (!keep.has(block.node)) { rest.forget(block.node); block.node.remove(); }
    let cursor = reading.firstChild;
    for (const {node} of next) {
      if (node === cursor) cursor = node.nextSibling;
      else reading.insertBefore(node, cursor);
    }
    renderedBlocks = next;
    page = next.map(({node}) => node).filter((node) => /^(?:P|UL|OL|FIGURE|H\d)$/.test(node.tagName));
    rest.arrive(next.map(({node}) => node).filter((node) => rewritten.has(node) || !ranks.has(node)), source);
    lineIndex = [...reading.querySelectorAll<HTMLElement>("[data-line]")]
      .map(node => ({line: Number(node.dataset.line), node})).filter(entry => Number.isFinite(entry.line));
    return rewritten;
  };
  // ---- finitions typographiques après rendu --------------------------------
  // Une figure demande la vignette du serveur, en essayant chaque chemin
  // candidat. Vrai quand elle est là, ou qu'il n'y en a pas.
  const loadImages = (block: HTMLElement): boolean => {
    // Une liste peut porter des figures.
    if (block.tagName !== "FIGURE") return [...block.querySelectorAll<HTMLElement>("figure")].map(loadImages).every(Boolean);
    const images = [...block.querySelectorAll<HTMLImageElement>("img.tex-figimg[data-candidates]")];
    // Ses marges changent : une figure qui dort le fait à son réveil.
    if (!images.length && !isResting(block)) block.classList.remove("has-image");
    for (const image of images) {
      if (image.hasAttribute("src")) continue;
      let candidates: string[] = [];
      try { candidates = JSON.parse(image.dataset.candidates || "[]"); } catch { candidates = []; }
      let next = 0;
      const tryNext = (): void => {
        const url = candidates[next++];
        if (url) { image.src = url; return; }
        image.remove(); loadImages(block);
        rest.start();
      };
      image.onerror = tryNext;
      image.onload = () => rest.start();
      tryNext();
    }
    return images.every((image) => image.complete || !image.isConnected);
  };
  // Notes en marge, à hauteur de leur appel, quand la colonne laisse la
  // place ; sinon elles restent en fin de document (.tex-notes).
  const SIDENOTE_WIDTH = 200, SIDENOTE_GAP = 32;
  const layoutSideNotes = (): void => {
    const items = new Map([...reading.querySelectorAll<HTMLElement>(".tex-notes li[data-fn]")].map(item => [item.dataset.fn, item]));
    const calls = enabled ? [...reading.querySelectorAll<HTMLElement>("sup.tex-fn[data-fn]")].filter(call => items.has(call.dataset.fn)) : [];
    const box = reading.getBoundingClientRect();
    const paddingRight = calls.length && typeof win.getComputedStyle === "function" ? Number.parseFloat(win.getComputedStyle(reading).paddingRight) || 0 : 0;
    const textRight = box.right - paddingRight;
    const beside = calls.length > 0 && textRight + SIDENOTE_GAP + SIDENOTE_WIDTH <= options.right.getBoundingClientRect().right - 16;
    reading.classList.toggle("has-sidenotes", beside);
    // Toutes les hauteurs se lisent d'un coup, puis s'écrivent : une note à la
    // fois, la prose se remettait en page à chacune.
    const notes = (beside ? calls : []).filter(call => !isResting(call)).map(call => {
      const note = doc.createElement("aside");
      note.className = "tex-sidenote";
      note.dataset.fn = call.dataset.fn;
      note.innerHTML = `<span class="tex-sidenote-n">${call.dataset.fn}</span>${items.get(call.dataset.fn)!.innerHTML}`;
      note.style.left = `${textRight - box.left + SIDENOTE_GAP}px`;
      note.style.width = `${SIDENOTE_WIDTH}px`;
      return {note, top: call.getBoundingClientRect().top - box.top - 2};
    });
    noteLayer.replaceChildren(...notes.map(({note}) => note));
    let floor = -Infinity;
    for (const {note, top, height} of notes.map(entry => ({...entry, height: entry.note.offsetHeight}))) {
      const at = Math.max(top, floor);
      note.style.top = `${at}px`;
      floor = at + height + 8;
    }
  };
  // Fiche de citation : titre, auteurs, revue et année, DOI, nombre d'appels.
  const citeCard = doc.createElement("div");
  citeCard.className = "tex-citecard";
  citeCard.setAttribute("role", "dialog");
  citeCard.hidden = true;
  doc.body.appendChild(citeCard);
  const citeText = createReferenceText(doc, options.katex, () => options.getContext?.() ?? {});
  let citeOpenFor: HTMLElement | null = null;
  const closeCiteCard = (): void => {
    if (citeCard.hidden) return;
    citeCard.hidden = true; citeCard.classList.remove("on");
    citeOpenFor?.classList.remove("open"); citeOpenFor = null;
  };
  const openCiteCard = (cite: HTMLElement): void => {
    if (citeOpenFor === cite) { closeCiteCard(); return; }
    closeCiteCard();
    const key = cite.dataset.cite || "";
    const entry = options.getContext?.().citations?.[key];
    const uses = reading.querySelectorAll(`.tex-cite[data-cite="${(win as Window & {CSS?: {escape(value: string): string}}).CSS?.escape?.(key) ?? key}"]`).length;
    const url = cite.dataset.url || entry?.url || "";
    if (entry) citeCard.replaceChildren(...citationLines(doc, entry, citeText));
    else citeCard.innerHTML = `<div class="tcc-title">Référence introuvable</div><div class="tcc-meta">La clé ${escapeHtml(key)} n’est dans aucun fichier .bib du document.</div>`;
    const row = doc.createElement("div"); row.className = "tcc-row";
    if (url && /^https?:\/\//i.test(url)) {
      const link = doc.createElement("a"); link.className = "tcc-btn"; link.href = url; link.target = "_blank"; link.rel = "noopener noreferrer";
      link.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>Ouvrir le DOI';
      row.appendChild(link);
    }
    const copy = doc.createElement("button"); copy.type = "button"; copy.className = "tcc-btn ghost";
    copy.textContent = "Copier la clé";
    copy.onclick = () => { void win.navigator.clipboard?.writeText(key).then(() => { copy.textContent = "Clé copiée"; }).catch(() => undefined); };
    row.appendChild(copy);
    citeCard.appendChild(row);
    const used = doc.createElement("div"); used.className = "tcc-used";
    used.textContent = uses > 1 ? `Citée ${uses} fois dans ce document · ${key}` : `Citée une fois dans ce document · ${key}`;
    citeCard.appendChild(used);
    citeCard.hidden = false;
    const rect = cite.getBoundingClientRect();
    const width = citeCard.offsetWidth, height = citeCard.offsetHeight;
    const left = Math.max(16, Math.min(rect.left, win.innerWidth - width - 16));
    const below = rect.bottom + 8 + height <= win.innerHeight - 16;
    citeCard.style.left = `${left}px`;
    citeCard.style.top = `${below ? rect.bottom + 8 : Math.max(16, rect.top - 8 - height)}px`;
    void citeCard.offsetWidth;
    citeCard.classList.add("on");
    cite.classList.add("open"); citeOpenFor = cite;
  };
  doc.addEventListener("pointerdown", (event) => {
    const target = event.target as Element | null;
    if (!citeCard.hidden && !citeCard.contains(target) && !target?.closest(".tex-cite")) closeCiteCard();
  });
  doc.addEventListener("keydown", (event) => { if (event.key === "Escape") closeCiteCard(); });
  options.right.addEventListener("scroll", closeCiteCard, {passive: true});
  let noting = 0;
  options.right.addEventListener("scroll", () => {
    if (!enabled || noting) return;
    noting = win.requestAnimationFrame(() => {
      noting = 0;
      if (!enabled) return;
      if (place.note()) resume();
      if (rest.waiting()) { rest.near(true); place.note(); }
    });
  }, {passive: true});
  reading.addEventListener("keydown", (event) => {
    const cite = (event.target as Element | null)?.closest<HTMLElement>(".tex-cite");
    if (cite && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); openCiteCard(cite); }
  });
  let layoutFrame = 0;
  const scheduleLayout = (): void => {
    if (layoutFrame || !enabled) return;
    // Les harnais de test montent la Lecture avec un `window` minimal.
    if (typeof win.requestAnimationFrame !== "function") { layoutSideNotes(); return; }
    layoutFrame = win.requestAnimationFrame(() => { layoutFrame = 0; layoutSideNotes(); });
  };
  const ResizeObserverConstructor = (win as Window & {ResizeObserver?: typeof ResizeObserver}).ResizeObserver;
  if (ResizeObserverConstructor) new ResizeObserverConstructor(scheduleLayout).observe(options.right);
  /** Ouvrir la Lecture : aller où l'on était dans l'autre vue. */
  let arrive: (() => void) | null = null;
  const land = (): void => { arrive?.(); arrive = null; rest.near(); };

  /** Tenir la place a pu arrêter un défilement doux : il repart d'où il est. On
   *  s'approchait déjà du même passage : s'en éloigner, c'est toujours partir. */
  const resume = (): void => {
    if (!heading || heading.strayed) return;
    const {line, nearing} = heading;
    if (revealSourceLine(line)) heading.nearing ||= nearing;
  };
  let late = false;
  /** Onglet caché : la fenêtre garde sa taille, plus rien d'autre n'en a. */
  const offScreen = (): boolean => !options.right.clientHeight && doc.documentElement.clientHeight > 0;
  /** Surlignages et marques du diff : à reposer quand la prose a changé, ou
   *  quand on y revient. */
  let dressed = false;
  const dress = (): void => { dressed = true; applyAnnotationHighlights(); applyDiffMarks(); };
  const render = (): void => {
    frame = 0;
    if (editing) return;
    // Pas sous la main : le texte neuf attend que le bouton soit relâché. Ni
    // onglet caché : la place qu'on tient ne s'y mesure pas.
    late = prose.choosing() || offScreen();
    if (late) return;
    const source = options.getEditor()?.getValue() || "";
    const context = options.getContext?.() || {};
    const contextKey = JSON.stringify(context);
    if (source === lastSource && contextKey === lastContext) {
      land();
      if (!dressed) dress();
      scheduleLayout(); options.onRendered?.(); return;
    }
    rest.after(formulaFonts(doc, win));
    if (!page.length) rest.look();
    let moved = false, scrolled = false;
    const show = (blocks: string[]): void => {
      scrolled = place.hold(() => {
        let rewritten: ReadonlySet<HTMLElement> = new Set();
        moved = prose.keep(() => renderedBlocks.map(({node}) => node), () => { rewritten = updateBlocks(blocks, source); });
        return rewritten;
      });
    };
    // Césure : la langue du document (babel, polyglossia), l'anglais sinon.
    // L'écrire, même pareille, refait le style de toute la prose.
    const lang = /\\(?:usepackage\[[^\]]*\b(?:french|francais|frenchb)\b[^\]]*\]\{babel\}|setmainlanguage\{french\}|selectlanguage\{french\})/.test(source) ? "fr" : "en";
    if (reading.lang !== lang) reading.lang = lang;
    try {
      show(renderLatexReadingBlocks(source, options.katex, context));
      lastSource = source; lastContext = contextKey;
    } catch (error) {
      show([`<p style="color:var(--status-error,#e0726a)">Rendu impossible : ${escapeHtml(String(error))}</p>`]);
      lastSource = null;
    }
    land();
    layoutSideNotes();
    dress();
    options.onRendered?.();
    if (scrolled) resume();
    if (moved && options.hasProsePill?.()) proseSelection();
  };
  const syncMode = (): void => {
    editButton.classList.toggle("on", options.right.style.display === "none" && !enabled);
    options.splitButton.classList.toggle("on", options.right.style.display !== "none" && !enabled);
  };
  const setRead = (next: boolean): void => {
    const root = doc.documentElement, {right} = options, editor = options.getEditor();
    const opening = next && !enabled, closing = !next && enabled;
    // Où l'on lit, tant que la vue qu'on quitte est encore à l'écran.
    const from = opening ? editor?.getPlace?.() : closing ? place.here() : null;
    if (opening) rest.lieDown(); else if (closing) rest.remember();
    arrive = opening ? () => { if (from) place.show(from); else right.scrollTop = 0; } : null;
    enabled = next;
    storage.setItem("texReadMode", next ? "1" : "0");
    // La Lecture prend tout le cadre et montre le panneau même quand le PDF est
    // fermé (latex_studio.css). Sa place à lui se lit avant, se rend après.
    if (opening) { root.classList.add("tex-read-only"); pdfTop = right.scrollTop; }
    right.classList.toggle("reading", next);
    readButton.classList.toggle("on", next);
    if (closing) { right.scrollTop = pdfTop; root.classList.remove("tex-read-only"); }
    if (next) render();
    else {
      applyAnnotationHighlights(); dressed = false;   // vide le registre en quittant
      options.onProseSelectionCleared?.();  // la pastille de prose avec lui
      if (from) editor?.showPlace?.(from);
    }
    if (!next) options.onRendered?.();   // le rail se vide en quittant la Lecture
    win.setTimeout(() => options.getEditor()?.refresh(), 60);
    syncMode();
  };
  readButton.onclick = () => setRead(!enabled);
  editButton.onclick = () => {
    if (enabled) setRead(false);
    options.setPdfVisible(false);
    syncMode();
  };
  options.popPdfButton?.addEventListener("click", () => { if (enabled) setRead(false); });
  reading.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const cite = target?.closest<HTMLElement>(".tex-cite");
    if (cite) { event.preventDefault(); openCiteCard(cite); return; }
    if (target?.closest("a")) return;
    const pdfTarget = target?.closest<HTMLElement>("[data-pdf-line], [data-tex-ref]");
    if (pdfTarget) {
      event.preventDefault();
      const line = Number(pdfTarget.dataset.pdfLine || pdfTarget.closest<HTMLElement>("[data-line]")?.dataset.line || 1);
      const reference = pdfTarget.dataset.texRef;
      const destination = reference ? options.getContext?.().referenceTargets?.[reference] : undefined;
      if (destination?.external) { options.openPdfAtLine?.(destination.line, destination); return; }
      setRead(false); options.setPdfVisible(true); options.openPdfAtLine?.(destination?.line || line, destination); return;
    }
    // Une sélection en cours n'est pas un clic de navigation : sans ça, finir
    // de surligner un passage renverrait aussitôt vers la source.
    if (!win.getSelection()?.isCollapsed) return;
    const element = (event.target as Element | null)?.closest<HTMLElement>("[data-line]");
    const editor = options.getEditor();
    if (!element || !editor) return;
    const line = Number.parseInt(element.dataset.line || "", 10) - 1;
    if (Number.isFinite(line)) options.revealLine(editor, line);
  });

  // ---- sélection de prose : commenter et envoyer au chat depuis la Lecture --
  const proseSelection = (): void => {
    const selection = win.getSelection();
    const editor = options.getEditor();
    if (!selection || !editor || !options.onProseSelection) return;
    if (selection.isCollapsed || selection.rangeCount === 0 || !selection.toString().trim()) {
      options.onProseSelectionCleared?.();
      return;
    }
    const range = selection.getRangeAt(0);
    if (!reading.contains(range.commonAncestorContainer)) return;
    // On envoie le passage SOURCE, pas le rendu : un commentaire se ré-ancre en
    // cherchant son texte dans le fichier (piège connu n°6).
    const found = words.sourceOf(range);
    if (!found) {
      options.onProseSelectionCleared?.();
      return;
    }
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) return;
    options.onProseSelection({
      text: lastSource!.slice(found.from, found.to),
      from: editor.posFromIndex(found.from) as StudioPosition,
      to: editor.posFromIndex(found.to) as StudioPosition,
      anchor: {
        box: reading.getBoundingClientRect(),
        caret: {left: rect.right, top: rect.top, bottom: rect.bottom},
      },
    });
  };
  // À la fin du geste : d'abord le texte neuf qui attendait, puis la pastille.
  let gesture = 0;
  const chosen = (): void => {
    win.clearTimeout(gesture);
    gesture = win.setTimeout(() => { if (late || options.getEditor()?.getValue() !== lastSource) render(); proseSelection(); }, 0);
  };
  const prose = createProseSelection({prose: reading, pane: options.right, window: win, isReading: () => enabled, onChosen: chosen});
  reading.addEventListener("mouseup", chosen);
  reading.addEventListener("keyup", (event) => { if (event.shiftKey) chosen(); });

  // ---- surlignage des annotations dans la prose rendue ---------------------
  // API CSS Custom Highlight : aucun nœud ajouté, donc les ancres `data-line`
  // et le calcul de sélection restent intacts. Les couleurs répondent à celles
  // des marques de l'éditeur (SWATCHES d'annotations.ts, alpha adouci).
  const HIGHLIGHT_COLORS: readonly string[] = ["amber", "red", "blue", "green", "purple", "comment"];
  const blockForLine = (line: number): HTMLElement | null => {
    let lo = 0, hi = lineIndex.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (lineIndex[mid]!.line <= line) lo = mid + 1; else hi = mid;
    }
    return lo ? lineIndex[lo - 1]!.node : null;
  };
  /** Où se lit une note. Son texte a pu bouger depuis : il se cherche au plus près. */
  const locateAnnotation = (annotation: {text: string; from: StudioPosition}): Range | null => {
    const editor = options.getEditor();
    if (!editor || lastSource === null) return null;
    let at = editor.indexFromPos(annotation.from);
    if (!lastSource.startsWith(annotation.text, at)) {
      const found = findAnnotationRange(lastSource, annotation, editor);
      if (!found) return null;
      at = editor.indexFromPos(found.from);
    }
    return words.rangeOf({from: at, to: at + annotation.text.length});
  };
  const applyAnnotationHighlights = (): void => {
    const registry = (win as unknown as {CSS?: {highlights?: Map<string, unknown>}}).CSS?.highlights;
    const HighlightCtor = (win as unknown as {Highlight?: new (...ranges: Range[]) => unknown}).Highlight;
    for (const color of HIGHLIGHT_COLORS) registry?.delete(`texc-read-${color}`);
    if (!registry || !HighlightCtor || !enabled || !options.getAnnotations) { badgeLayer.replaceChildren(); return; }
    const byColor = new Map<string, Range[]>(), badges: HTMLElement[] = [], box = reading.getBoundingClientRect();
    const annotations = options.getAnnotations();
    const numbers = new Map(annotations.filter(annotation => annotation.kind !== "hl").map((annotation, index) => [annotation, index + 1]));
    for (const annotation of annotations) {
      if (!annotation.text) continue; // note du PDF qu'on n'a pas située dans la source
      const span = locateAnnotation(annotation);
      if (!span) continue;
      // une note prend sa teinte, comme dans l'éditeur et sur le PDF (2026-11-09)
      const color = HIGHLIGHT_COLORS.includes(annotation.color || "") ? annotation.color as string : "amber";
      const list = byColor.get(color) || [];
      list.push(span);
      byColor.set(color, list);
      if(annotation.id && annotation.kind !== "hl" && !isResting(span.startContainer.parentElement!)) {
        const rect=span.getBoundingClientRect();
        const badge=doc.createElement("button");
        badge.className=`atelier-annotation-number texread-annotation-number note-c-${color}`;
        badge.textContent=String(annotation.number || numbers.get(annotation) || 1);
        badge.setAttribute("aria-label",`Annotation ${badge.textContent}`);
        badge.style.left=Math.max(0,rect.left-box.left-25)+"px";badge.style.top=(rect.top-box.top)+"px";
        badge.onclick=event=>{event.stopPropagation();options.onAnnotationClick?.(annotation.id!,badge.getBoundingClientRect());};
        badges.push(badge);
      }
    }
    badgeLayer.replaceChildren(...badges);
    for (const [color, list] of byColor) registry.set(`texc-read-${color}`, new HighlightCtor(...list));
    const draft = options.getDraft?.(), lit = draft && locateAnnotation(draft);
    if (lit) registry.set("texc-read-draft", new HighlightCtor(lit));
  };
  reading.addEventListener("click",event=>{
    if(win.getSelection()?.toString().trim()) return;
    for(const annotation of options.getAnnotations?.() || []) {
      if(!annotation.id) continue;
      const range=locateAnnotation(annotation);
      const hit=range && !isResting(range.startContainer.parentElement!) && [...range.getClientRects()].find(rect=>event.clientX>=rect.left&&event.clientX<=rect.right&&event.clientY>=rect.top&&event.clientY<=rect.bottom);
      if(hit){event.stopPropagation();options.onAnnotationClick?.(annotation.id,hit);return;}
    }
  });
  if(typeof ResizeObserver!=="undefined") new ResizeObserver(()=>{
    if(!enabled||offScreen()) return;
    if(late) render();
    // Une image arrive, la colonne s'élargit : ce qu'on lit reste où il est.
    if(place.settle()) resume();
    shape = {inner: win.innerWidth, pane: options.right.clientWidth, column: reading.offsetWidth, size: fontSize};
    applyAnnotationHighlights(); scheduleLayout();
  }).observe(reading);
  // ---- édition sur place : double-clic sur un paragraphe -------------------
  // Le rendu est irréversible mot à mot (citations, math, commandes) : on
  // n'édite donc jamais la prose rendue, mais le SOURCE du bloc, que le rendu
  // borne exactement (`data-line`…`data-line-end`). ⌘⏎ ou ⇧⏎ applique via
  // replaceRange — la sélection, les marques et le défilement de l'éditeur se
  // remappent naturellement — puis l'hôte sauvegarde. Échap abandonne.
  let editing = false;
  const editBlock = (holder: HTMLElement): void => {
    const editor = options.getEditor();
    if (!editor || editing || !options.onBlockEdited) return;
    const from = Number.parseInt(holder.dataset.line || "", 10) - 1;
    const to = Number.parseInt(holder.dataset.lineEnd || "", 10) - 1;
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return;
    const lastLength = (editor.getLine(to) || "").length;
    const sourceText = editor.getRange({line: from, ch: 0}, {line: to, ch: lastLength});
    editing = true;
    place.stayOn(holder);
    const area = doc.createElement("textarea");
    area.className = "texread-edit";
    area.value = sourceText;
    area.rows = Math.max(3, sourceText.split("\n").length + 1);
    area.setAttribute("aria-label", `Éditer les lignes ${from + 1} à ${to + 1}`);
    holder.replaceChildren(area);
    holder.classList.add("editing");
    area.focus();
    const leave = (apply: boolean): void => {
      if (!editing) return;
      editing = false;
      lastSource = null;
      const next = area.value;
      if (apply && next !== sourceText) {
        // Recontrôle juste avant d'écrire : un agent a pu recharger le buffer
        // pendant l'édition. Si le bloc a bougé, ne rien écraser — re-rendre.
        const still = options.getEditor();
        const same = still && still.getRange({line: from, ch: 0}, {line: to, ch: (still.getLine(to) || "").length}) === sourceText;
        if (same) {
          still.replaceRange(next, {line: from, ch: 0}, {line: to, ch: (still.getLine(to) || "").length});
          options.onBlockEdited?.();
          return;  // le change de l'éditeur re-rend déjà la vue
        }
      }
      render();
    };
    area.addEventListener("keydown", (event) => {
      const key = event as KeyboardEvent;
      if (key.key === "Escape") { key.preventDefault(); leave(false); }
      else if (key.key === "Enter" && (key.metaKey || key.ctrlKey || key.shiftKey)) {
        key.preventDefault();
        leave(true);
      }
      key.stopPropagation();
    });
    area.addEventListener("blur", () => leave(true));
  };
  reading.addEventListener("dblclick", (event) => {
    const holder = (event.target as Element | null)?.closest<HTMLElement>("p[data-line-end]");
    if (!holder || !enabled) return;
    if ((event.target as Element | null)?.closest("a, button, .katex, .tex-unsupported")) return;
    event.preventDefault();
    win.getSelection()?.removeAllRanges();
    options.onProseSelectionCleared?.();
    editBlock(holder);
  });

  const bind = (): void => {
    const editor = options.getEditor();
    if (bound || !editor) return;
    bound = true;
    // un rendu par frappe = 8 passes regex + KaTeX + innerHTML sur tout le
    // document ; 250 ms d'accalmie suffisent au confort de lecture (le mode
    // Lecture n'est pas la frappe : l'utilisateur lit pendant qu'il n'édite pas)
    let renderTimer = 0;
    editor.on("change", () => {
      if (!enabled || editing) return;
      win.clearTimeout(renderTimer);
      renderTimer = win.setTimeout(() => {
        if (enabled && !frame && !editing) frame = win.requestAnimationFrame(render);
      }, 250);
    });
    if (storage.getItem("texReadMode") === "1") setRead(true);
  };
  syncMode();
  // ---- marques du diff dans la prose (liées au bouton comparaison) --------
  // Elles n'apparaissent QUE pendant une comparaison : la Lecture sert aussi à
  // relire au propre, une prose constamment barbouillée ne s'y prête pas.
  let diffMarks: readonly ReadingMark[] = [], diffText = "";
  const cuts = createReadingCuts({document: doc, stayOn: (block) => place.stayOn(block), pointOf: (at) => diffText === lastSource ? words.pointOf(at) : null});
  const applyDiffMarks = (): void => {
    // Faites pour un autre texte que celui de la page : celles qu'on voit y
    // restent, les bonnes arrivent avec lui.
    if (enabled && diffMarks.length && diffText !== lastSource) return;
    const removed = new Map<HTMLElement, ReadingMark[]>();
    if (enabled) for (const mark of diffMarks) {
      const block = mark.kind === "del" && (words.blockOf(mark.at) ?? blockForLine(mark.line + 1));
      if (block) removed.set(block, [...removed.get(block) ?? [], mark]);
    }
    cuts.show(removed);
    const registry = (win as unknown as {CSS?: {highlights?: Map<string, unknown>}}).CSS?.highlights;
    const HighlightCtor = (win as unknown as {Highlight?: new (...ranges: Range[]) => unknown}).Highlight;
    registry?.delete("texc-read-diff");
    registry?.delete("texc-read-diff-bridge");
    if (!enabled || !diffMarks.length) return;
    const added: Range[] = [];
    const bridged: Range[] = [];
    for (const mark of diffMarks) {
      if (mark.kind === "del") continue;
      // Les « ponts » (inchangés absorbés par la fusion) vont dans un registre
      // à part, peint plus pâle.
      const range = words.rangeOf({from: mark.at, to: mark.at + mark.text.length});
      if (range) (mark.kind === "bridge" ? bridged : added).push(range);
    }
    if (registry && HighlightCtor) {
      if (added.length) registry.set("texc-read-diff", new HighlightCtor(...added));
      if (bridged.length) registry.set("texc-read-diff-bridge", new HighlightCtor(...bridged));
    }
  };
  const setDiffMarks = (marks: readonly ReadingMark[], text: string): void => {
    diffMarks = marks; diffText = text;
    applyDiffMarks();
  };

  // En vue Lecture l'éditeur est masqué (`tex-read-only`) : y déplacer le
  // curseur ne montre RIEN. On vise donc l'ancre `data-line` la plus proche
  // avant la ligne demandée — le rendu n'a pas d'ancre pour chaque ligne
  // source, la plus proche en amont est le bon voisinage.
  const revealSourceLine = (line: number, stay = false): boolean => {
    if (!enabled) return false;
    const target = blockForLine(line + 1) || reading.querySelector<HTMLElement>("[data-line]");
    if (!target) return false;
    rest.around(target);
    const screen = options.right.getBoundingClientRect(), box = target.getBoundingClientRect();
    // Déjà à l'écran, la page ne bouge pas, sauf si elle s'en allait ailleurs.
    const leaving = isHeading() && heading!.left > 1;
    const going = !stay || leaving || box.top < screen.top || box.bottom > screen.bottom;
    // Entre des blocs qui se réveillent, un défilement doux manquerait son but.
    if (going) target.scrollIntoView({block: "start", behavior: rest.waiting() || win.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"});
    target.classList.add("tr-jump");
    const trip = heading = going ? {line, block: target, left: leftTo(target), nearing: !heading, strayed: false} : null;
    win.setTimeout(() => { target.classList.remove("tr-jump"); if (heading === trip) heading = null; }, 900);
    return true;
  };

  // Compteur « k / N » transitoire pour ⌥↓/⌥↑ : la barre d'état de l'hôte est
  // masquée en Lecture, le repère doit vivre DANS la vue.
  let navPill: HTMLElement | null = null;
  let navPillTimer = 0;
  const revealChange = (line: number, index: number, total: number): boolean => {
    if (!revealSourceLine(line, true)) return false;
    if (!navPill) {
      navPill = doc.createElement("span");
      navPill.className = "tr-navpill";
      navPill.setAttribute("aria-live", "polite");
      options.right.appendChild(navPill);
    }
    navPill.textContent = `${index + 1} / ${total}`;
    navPill.classList.add("show");
    win.clearTimeout(navPillTimer);
    navPillTimer = win.setTimeout(() => navPill?.classList.remove("show"), 1600);
    return true;
  };

  const shownLines = (): {from: number; to: number} | null => {
    if (!enabled || !lineIndex.length) return null;
    const screen = options.right.getBoundingClientRect();
    /** Rang du premier bloc dont ce bord passe sous cette hauteur. */
    const below = (edge: "top" | "bottom", y: number): number => {
      let lo = 0, hi = lineIndex.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (boxOf(lineIndex[mid]!.node)[edge] <= y) lo = mid + 1; else hi = mid;
      }
      return lo;
    };
    const first = lineIndex[Math.min(below("bottom", screen.top + 4), lineIndex.length - 1)]!, next = lineIndex[below("top", screen.bottom - 4)];
    const from = first.line - 1, to = next ? next.line - 2 : (options.getEditor()?.lineCount() ?? first.line) - 1;
    // En route vers un passage, c'est lui qu'on regarde : une deuxième touche,
    // avant la fin du défilement, le décide au lieu d'y retourner.
    return isHeading() && (heading!.line < from || heading!.line > to) ? {from: heading!.line, to: heading!.line} : {from, to};
  };

  return {bind, render, setRead, syncMode, isReading: () => enabled,
    revealSourceLine, revealChange, shownLines, setDiffMarks, refreshAnnotations: applyAnnotationHighlights};
}

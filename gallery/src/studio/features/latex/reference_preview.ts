/** La fiche au survol d'une citation ou d'un renvoi : l'article, la figure,
 *  l'équation, et où mène ⌘ clic.
 *
 *  Elle montre le texte d'aujourd'hui, enregistré ou non ; les numéros sont ceux
 *  de la dernière compilation. */
import type {StudioEditor, StudioLinks, TextSpan} from "../../core/editor_contract";
import {keys} from "../../core/keys";
import {formulaFonts} from "./formula_fonts";
import type {KatexRenderer, ReadingContext} from "./reading";
import {readFloat, readingImageCandidates} from "./reading_render";
import {printedName} from "./reading_source";
import {countUses, formulaRow, isActive, keyAt, labelAt, namedAt, type NamedKind, type NamedPlace, type ReferenceKey} from "./reference_keys";
import {citationLines, createReferenceText} from "./reference_text";

export interface ReferencePreviewOptions {
  readonly path: string;
  getEditor(): StudioEditor | null;
  getContext(): ReadingContext;
  /** Relit le document : ce qui manque vient peut-être d'y être écrit. */
  refresh(): Promise<void>;
  readFile(path: string): Promise<string>;
  /** Montre ces lignes du fichier ouvert (la première est 0). */
  revealLines(from: number, to: number): void;
  openFile(path: string, line: number): void;
  openEntry(path: string, key: string): void;
  readonly katex: KatexRenderer;
  readonly document: Document;
  readonly window: Window;
}

/** Une image plus lente que cela arrive dans la fiche déjà ouverte. */
const IMAGE_WAIT = 700;
/** Le premier paragraphe d'une section tient dans ces caractères ; la fiche n'en
 *  montre que quelques lignes. */
const OPENING = 3000;
/** Le document n'est pas relu plus souvent pour une clé inconnue. */
const REFRESH_EVERY = 3000;

/** Son nom, l'accord de « appelé », et où mène ⌘ clic. */
const KINDS: Record<NamedKind, readonly [name: string, called: string, leads: string]> = {
  figure: ["Figure", "Appelée", "va à la figure"], table: ["Tableau", "Appelé", "va au tableau"],
  algorithm: ["Algorithme", "Appelé", "va à l’algorithme"], listing: ["Code", "Appelé", "va au code"],
  equation: ["Équation", "Appelée", "va à l’équation"], statement: ["Énoncé", "Appelé", "va à l’énoncé"],
  item: ["Point", "Appelé", "va au point"], note: ["Note", "Appelée", "va à la note"],
  appendix: ["Annexe", "Appelée", "va à l’annexe"], chapter: ["Chapitre", "Appelé", "va au chapitre"],
  section: ["Section", "Appelée", "va à la section"], part: ["Partie", "Appelée", "va à la partie"],
};
const HEADINGS: ReadonlySet<NamedKind> = new Set(["appendix", "chapter", "section", "part"]);

const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const lineOf = (text: string, at: number): number => {
  let line = 0;
  for (let next = text.indexOf("\n"); next >= 0 && next < at; next = text.indexOf("\n", next + 1)) line += 1;
  return line;
};
const quoted = (key: string): string => key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function createReferencePreview(options: ReferencePreviewOptions): StudioLinks<ReferenceKey> {
  const {document: doc, window: win} = options;
  const element = (tag: string, className: string, text = ""): HTMLElement => {
    const made = doc.createElement(tag);
    made.className = className;
    made.textContent = text;
    return made;
  };
  const foot = (...parts: string[]): HTMLElement => element("div", "tcc-used", parts.filter(Boolean).join(" · "));
  const card = (...parts: Array<HTMLElement | null>): HTMLElement => {
    const made = element("div", "tex-refcard");
    made.append(...parts.filter((part): part is HTMLElement => part !== null));
    return made;
  };

  /** Les fichiers du document, l'ouvert tel qu'il est à l'écran. */
  const texts = (): Array<[path: string, text: string]> => {
    const live = options.getEditor()?.getValue() ?? "", others = [...options.getContext().files ?? []].filter(([path]) => path !== options.path);
    return [[options.path, live], ...others];
  };
  const sources = (): Array<[path: string, text: string]> => texts().filter(([path]) => !path.endsWith(".bib"));
  const times = (link: ReferenceKey): string => {
    const count = sources().reduce((total, [, text]) => total + countUses(text, link), 0);
    return count ? `${count} fois` : "";
  };

  const prose = createReferenceText(doc, options.katex, options.getContext);

  // ---- citations -----------------------------------------------------------
  /** « \bibitem{clé} » : une bibliographie écrite dans le .tex. */
  const itemOf = (key: string): {path: string; text: string; at: number; words: string} | null => {
    const item = new RegExp(`\\\\bibitem\\s*(?:\\[(?:[^\\]{}]|\\{(?:[^{}]|\\{[^{}]*\\})*\\})*\\]\\s*)?\\{\\s*${quoted(key)}\\s*\\}`, "g");
    for (const [path, text] of sources()) {
      item.lastIndex = 0;
      for (let hit = item.exec(text); hit; hit = item.exec(text)) {
        if (!isActive(text, hit.index)) continue;
        const from = item.lastIndex, length = text.slice(from).search(/\\bibitem(?![a-zA-Z])|\\end\s*\{thebibliography\}/);
        return {path, text, at: hit.index, words: text.slice(from, length < 0 ? from + 1000 : from + length).trim()};
      }
    }
    return null;
  };
  const citation = (link: ReferenceKey): HTMLElement | null => {
    const entry = options.getContext().citations?.[link.key], count = times(link);
    const used = foot(count && `Citée ${count}`, keys("⌘ clic ouvre la référence"));
    if (entry) return card(...citationLines(doc, entry, prose, true), used);
    const item = itemOf(link.key);
    return item && card(prose(item.words, "trc-text"), used);
  };

  // ---- renvois -------------------------------------------------------------
  interface Found {path: string; text: string; at: number; place: NamedPlace}
  const titleOver = (text: string, {from}: TextSpan): {number: string; title: string} | null => options.getEditor()?.titleAt?.(text, from + 1) ?? null;
  /** Ce que nomme l'étiquette `key`, posée en `at`. */
  const placeOf = (key: string, text: string, at: number): NamedPlace => {
    const {environments, references} = options.getContext(), {within, ...place} = namedAt(text, at, environments), number = references?.[key];
    return within && number && number !== titleOver(text, place)?.number ? within : place;
  };
  const locate = (key: string): Found | null => {
    for (const [path, text] of sources()) {
      const at = labelAt(text, key);
      if (at >= 0) return {path, text, at, place: placeOf(key, text, at)};
    }
    return null;
  };

  const images = async (names: readonly string[]): Promise<HTMLElement | null> => {
    const {macros = {}, imageBases = []} = options.getContext(), frame = element("div", "trc-figures");
    const loading = names.map((name) => new Promise<void>((done) => {
      const candidates = readingImageCandidates(name.replace(/\\[a-zA-Z]+/g, (macro) => macros[macro] ?? macro), imageBases);
      const image = doc.createElement("img");
      image.alt = "";
      image.draggable = false;
      const next = (): void => {
        const candidate = candidates.shift();
        if (candidate) image.src = `/thumb?path=${encodeURIComponent(candidate)}&w=1200`;
        else { image.remove(); if (!frame.childElementCount) frame.remove(); done(); }
      };
      image.onload = () => done();
      image.onerror = next;
      frame.append(image);
      next();
    }));
    if (!names.length) return null;
    await Promise.race([Promise.all(loading), new Promise((late) => win.setTimeout(late, IMAGE_WAIT))]);
    return frame.childElementCount ? frame : null;
  };

  const floating = async (key: string, {text, place}: Found, title: string): Promise<Array<HTMLElement | null>> => {
    const {captions, parts, images: names} = readFloat(text.slice(place.inside.from, place.inside.to));
    const caption = (captions.find(({label}) => label === key) ?? captions[0])?.text ?? parts[0];
    return [
      place.kind === "figure" ? await images(names) : null,
      element("div", "tcc-title", title),
      caption === undefined ? null : prose(caption, "trc-text"),
    ];
  };

  const formula = async ({text, at, place}: Found): Promise<HTMLElement | null> => {
    const span = formulaRow(text, place, at) ?? place.inside, name = place.name!.replace(/\*$/, "");
    // Sans la ponctuation de la phrase où elle se trouve.
    const written = text.slice(span.from, span.to).replace(/\\(?:label|tag\*?)\s*\{[^{}]*\}/g, "").replace(/(\\right\s*\.)?(?:\s|\\[,;:!]|[,.;])*$/, "$1");
    // Étoilées, elles ne portent plus de numéro : c'est le titre de la fiche.
    const shown = prose(name === "subequations" ? written.replace(/\\(begin|end)\s*\{(\w+)\}/g, "\\$1{$2*}")
      : `\\begin{${name}*}${name === "alignat" ? "{9}" : ""}${written}\\end{${name}*}`, "trc-formula");
    if (!shown || shown.querySelector(".katex-error, .tex-matherr")) return element("div", "trc-source", written.trim());
    await formulaFonts(doc, win);
    return shown;
  };

  const reference = async (link: ReferenceKey): Promise<HTMLElement | null> => {
    const context = options.getContext(), number = context.references?.[link.key] ?? "", found = locate(link.key);
    if (!found) {
      const place = context.places?.[link.key], external = context.referenceTargets?.[link.key];
      if (!number && !external) return null;
      // L'étiquette vient d'une macro, ou d'un autre document : son numéro seul est connu.
      return card(element("div", "tcc-title", number || link.key), place ? prose(place.title, "trc-text") : null,
        foot(place ? `Page ${place.page}` : "", external ? keys(`⌘ clic ouvre ${fileName(external.path)}`) : ""));
    }
    const {path, text, at, place} = found, kind = place.kind === "chapter" && /^[A-Z](?:\.|$)/.test(number) ? "appendix" : place.kind;
    const [plain, called, leads] = KINDS[kind], heading = titleOver(text, HEADINGS.has(kind) ? place : {from: at, to: at});
    const under = heading ? `${heading.number} ${heading.title}`.trim() : "", count = times(link);
    const name = kind === "statement" ? printedName(place.name!, context.environments) ?? place.name!.replace(/^./, (first) => first.toUpperCase()) : plain;
    const title = `${name} ${number}`.trim(), used = foot(count && `${called} ${count}`, keys(`⌘ clic ${path === options.path ? leads : `ouvre ${fileName(path)}`}`));
    if (HEADINGS.has(kind)) {
      const headed = kind === "section" ? under || title : [title, heading?.title].filter(Boolean).join(" · ");
      return card(element("div", "tcc-title", headed), prose(text.slice(place.inside.from, Math.min(place.inside.to, place.inside.from + OPENING)), "trc-text is-opening", true), used);
    }
    if (kind === "equation") {
      const shown = card(await formula(found), element("div", "tcc-title", title), under ? element("div", "trc-text", under) : null, used);
      shown.classList.add("is-formula");
      return shown;
    }
    if (kind === "figure" || kind === "table" || kind === "algorithm" || kind === "listing") return card(...await floating(link.key, found, title), used);
    return card(element("div", "tcc-title", title), prose(text.slice(place.inside.from, place.inside.to), "trc-text"), used);
  };

  // ---- la fiche ------------------------------------------------------------
  const describe = (link: ReferenceKey): Promise<HTMLElement | null> => link.kind === "citation" ? Promise.resolve(citation(link)) : reference(link);
  let read = -Infinity;
  /** Une clé inconnue : le document est peut-être plus récent que ce qu'on en sait. */
  const reread = async (): Promise<void> => {
    if (win.performance.now() - read < REFRESH_EVERY) return;
    await options.refresh();
    read = win.performance.now();
  };
  const missing = ({key, kind}: ReferenceKey): HTMLElement => kind === "citation"
    ? card(element("div", "tcc-title", "Référence introuvable"), element("div", "trc-text", `La clé ${key} n’est dans aucun fichier .bib du document.`))
    : card(element("div", "tcc-title", "Renvoi introuvable"), element("div", "trc-text", `Aucune étiquette ${key} dans le document.`));

  return {
    at: (text, position, side) => keyAt(text, position, side),
    async preview(link) {
      const shown = await describe(link);
      if (shown) return shown;
      await reread();
      return await describe(link) ?? (link.known ? missing(link) : null);
    },
    open(link) {
      const {key} = link, context = options.getContext();
      const go = (path: string, text: string, {from, to}: TextSpan): void => {
        if (path === options.path) options.revealLines(lineOf(text, from), lineOf(text, to));
        else options.openFile(path, lineOf(text, from) + 1);
      };
      if (link.kind === "citation") {
        const entry = new RegExp(`@\\w+\\s*[{(]\\s*${quoted(key)}\\s*,`);
        const bib = [...context.files ?? []].reverse().find(([path, text]) => path.endsWith(".bib") && entry.test(text));
        if (bib) { options.openEntry(bib[0], key); return; }
        const item = itemOf(key);
        if (item) go(item.path, item.text, {from: item.at, to: item.at});
        return;
      }
      const found = locate(key), external = context.referenceTargets?.[key];
      if (!found) { if (external) options.openFile(external.path, external.line); return; }
      const target = ({text, at}: {text: string; at: number}): TextSpan => {
        const place = placeOf(key, text, at);
        return HEADINGS.has(place.kind) ? {from: place.from, to: place.from} : place;
      };
      if (found.path === options.path) { go(found.path, found.text, target(found)); return; }
      // Le fichier a pu changer depuis qu'on l'a lu : la ligne se cherche dans celui d'aujourd'hui.
      void options.readFile(found.path).catch(() => found.text).then((text) => {
        const at = labelAt(text, key), now = at < 0 ? found : {text, at};
        go(found.path, now.text, target(now));
      });
    },
  };
}

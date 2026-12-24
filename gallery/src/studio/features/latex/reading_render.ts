import type {KatexRenderer, ReadingContext} from "./reading";
import {
  SHOWN, SIGNS, STATEMENTS, SWITCHES, TAGS,
  accented, angleText, chemistry, escapeHtml, isAccent, isReference, numberText, quantity, referenceText, referredKeys, silentEnd, unitText,
} from "./reading_commands";
import {argumentsAt, chapterPrefix, flat, groupEnd, numbering, readLatexSource, type ReadingBlock, type ReadingItem} from "./reading_source";

/** Les blocs de la Lecture en HTML. Le texte se lit commande par commande : ce
 *  qui est connu prend la forme du PDF, une commande de mise en page n'écrit
 *  rien, et une commande inconnue reste visible, avec son texte. */

const formulaCaches = new WeakMap<KatexRenderer, Map<string, string>>();
const MAX_FORMULA_CACHE_CHARACTERS = 2_000_000;
/** Une macro qui s'appelle elle-même s'arrête là, au lieu de figer la page ; et des
 *  groupes ouverts l'un dans l'autre sans fin se montrent tels quels. */
const MAX_EXPANSIONS = 1000, MAX_NESTING = 100;
type Arguments = ReturnType<typeof argumentsAt>;

/** Commandes de texte que KaTeX ne connaît pas, et qu'une macro emmène dans une formule. */
const MATH_MACROS: Record<string, string> = {"\\ensuremath": "#1", "\\mbox": "\\text{#1}", "\\xspace": "", "\\upmu": "\\mu"};
/** Les signes de nos unités, écrits comme KaTeX les lit. */
const MATH_SIGNS: Record<string, string> = {"\u2009": "\\,", "%": "\\%", "µ": "\\mu ", "′": "'", "″": "''"};
/** Les mesures de siunitx dans une formule : « $T = \SI{5}{\kelvin}$ ». */
function measured(tex: string, macros: Record<string, string>): string {
  const command = /\\(SI|qty|si|unit|num|ang)(?![a-zA-Z])/g;
  let out = "", last = 0;
  for (let hit = command.exec(tex); hit; hit = command.exec(tex)) {
    const name = hit[1]!, args = argumentsAt(tex, command.lastIndex), before = args.option(), first = args.group();
    if (first === undefined || macros[`\\${name}`] !== undefined) continue;
    const unit = /^(?:SI|qty)$/.test(name) ? args.group() : /^(?:si|unit)$/.test(name) ? first : undefined;
    const value = /^(?:si|unit)$/.test(name) ? before : first;
    out += tex.slice(last, hit.index) + ((value ? (name === "ang" ? angleText : numberText)(value) : "") + (value && unit ? "\u2009" : "")
      + (unit ? `\\mathrm{${unitText(unit)}}` : "")).replace(/[\u2009%µ′″]/g, (sign) => MATH_SIGNS[sign]!);
    last = command.lastIndex = args.at;
  }
  return last ? out + tex.slice(last) : tex;
}

/** Ce qu'un flottant sans légende montre, et le mot de son bouton. */
const floatNames = (name: string): [string, string] => /tab|tblr/.test(name) ? ["Tableau", "le tableau"]
  : /^algorithm/.test(name) ? ["Algorithme", "l’algorithme"] : name === "listing" ? ["Code", "le code"] : ["Figure", "la figure"];

/** Les légendes d'un flottant, dans l'ordre du texte, et ses images. */
function readFloat(text: string): {captions: Array<{text: string; numbered: boolean; label?: string}>; parts: string[]; images: string[]} {
  const captions: Array<{text: string; numbered: boolean; label?: string}> = [], parts: string[] = [], images: string[] = [];
  const token = /\\(begin|end)\s*\{sub(?:figure|table|float|caption(?:block|group))\*?\}|\\(caption|captionof|subcaption|subfloat|subfigure|subcaptionbox|label|includegraphics)(\*?)(?![a-zA-Z])/g;
  let inside = 0, waiting: string | undefined;
  for (let hit = token.exec(text); hit; hit = token.exec(text)) {
    if (hit[1]) { inside = Math.max(0, inside + (hit[1] === "begin" ? 1 : -1)); continue; }
    const name = hit[2]!, args = argumentsAt(text, token.lastIndex);
    const option = args.option();
    if (name === "captionof") args.group();
    // \subfloat[légende]{image} : l'image se lit ensuite.
    if (name === "subfloat" || name === "subfigure") { if (option !== undefined) { parts.push(option); token.lastIndex = args.at; } continue; }
    if (name === "includegraphics") args.option();
    const group = args.group();
    if (group === undefined) continue;
    token.lastIndex = args.at;
    if (name === "includegraphics") images.push(group.replace(/[{}]/g, "").trim());
    else if (name === "label") {
      const last = captions[captions.length - 1];
      if (inside) continue;
      if (last && !last.label) last.label = group; else waiting ??= group;
    } else if (name.startsWith("sub") || inside) parts.push(group);
    else captions.push({text: group, numbered: !hit[3], label: /\\label\{([^}]*)\}/.exec(group)?.[1]});
  }
  if (waiting && captions[0] && !captions[0].label) captions[0].label = waiting;
  return {captions, parts, images};
}

export function renderLatexReadingHtml(source: string, katex: KatexRenderer, context: ReadingContext = {}): string {
  return renderLatexReadingBlocks(source, katex, context).join("\n");
}

export function renderLatexReadingBlocks(source: string, katex: KatexRenderer, context: ReadingContext = {}): string[] {
  const {blocks, formulas, codes, whole, depth: numberedDepth} = readLatexSource(String(source || ""), context);
  const footnotes: string[] = [];
  let expansions = 0, nesting = 0;

  /** Une commande que la Lecture ne sait pas rendre reste lisible, telle quelle. */
  const unsupported = (text: string): string => `<code class="tex-unsupported" title="Commande LaTeX — consulter le PDF pour le rendu exact">${
    escapeHtml(text.replace(/\x00([MT])(\d+)\x00/g, (_mark, kind: string, index: string) => kind === "M" ? `$${formulas[Number(index)]?.source ?? ""}$` : codes[Number(index)] ?? ""))}</code>`;
  const link = (url: string, html: string): string => /^https?:\/\//i.test(url)
    ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${html}</a>` : html;
  const address = (raw: string): string => raw.trim().replace(/\\([%#_&~{}])/g, "$1");

  const cite = (command: string, args: Arguments): string | undefined => {
    const first = args.option(), second = args.option();
    let keys = args.group();
    if (keys === undefined) return undefined;
    if (command === "nocite") return "";
    if (command === "citetext") return `(${prose(keys)})`;
    if (/cites$/.test(command)) {
      for (;;) { args.option(); args.option(); const more = args.group(); if (more === undefined) break; keys += "," + more; }
    }
    const note = second ?? first, after = note ? ", " + prose(note) : "", before = second !== undefined && first ? prose(first) + " " : "";
    // \citet : « Ren et al. (2021) », comme natbib ; sinon « Ren et al., 2021 ».
    const textual = /^(?:citet|citealt|textcites?)$/i.test(command), open = !/^citeal/i.test(command);
    const list = keys.split(",");
    const labels = list.map((raw, rank) => {
      const key = raw.trim(), entry = context.citations?.[key], last = rank === list.length - 1;
      const authors = escapeHtml(entry?.names || ""), year = escapeHtml(entry?.year || ""), dated = textual && open && authors && year;
      const label = dated ? `${authors} (${rank ? "" : before}${year}${last ? after : ""})` : textual && authors && year ? `${authors} ${year}`
        : (/^citeauthor/i.test(command) && authors) || (/^citeyear/i.test(command) && year) || escapeHtml(entry?.label || key);
      const title = entry?.title || `Référence non résolue : ${key}`;
      const url = entry?.url && /^https?:\/\//i.test(entry.url) ? ` data-url="${escapeHtml(entry.url)}"` : "";
      // Une fiche s'ouvre au clic (titre, auteurs, revue, DOI) : plus de
      // départ direct vers le DOI au moindre clic dans la prose.
      return `<span class="tex-cite${entry ? "" : " unresolved"}" role="button" data-cite="${escapeHtml(key)}"${url} tabindex="0" title="${escapeHtml(title)}">${label}</span>`
        + (last && textual && !dated ? after : "");
    }).join("; ");
    if (textual) return labels;
    return /^(?:citeauthor|citeyear|citealp)$/i.test(command) ? before + labels + after : `(${before}${labels}${after})`;
  };
  const reference = (command: string, keys: string): string => referredKeys(command, keys).map((key) => {
    const place = context.places?.[key], number = context.references?.[command === "subref" ? "sub@" + key : key];
    const shown = command === "pageref" ? place?.page : command === "nameref" ? place && prose(place.title) : number && escapeHtml(referenceText(command, key, number));
    return `<button type="button" class="tex-ref" data-tex-ref="${escapeHtml(key)}" title="Voir dans le PDF">${shown || `§${escapeHtml(key)}`}</button>`;
  }).join(", ");
  /** Notes numérotées : la note va en marge, ou en fin de document quand la place
   *  manque ; l'infobulle, en texte seul, reste pour le survol. */
  const footnote = (text: string): string => {
    const note = prose(flat(text)), title = note.replace(/<br>/g, " ").replace(/<[^>]*>/g, "")
      .replace(/\x00M(\d+)\x00/g, (_mark, index: string) => escapeHtml(formulas[Number(index)]?.source || ""));
    const number = footnotes.push(note);
    return `<sup class="tex-fn" data-fn="${number}" title="${title}">${number}</sup>`;
  };
  const inlineFormula = (tex: string): string => `\x00M${formulas.push({source: tex.trim(), display: false}) - 1}\x00`;
  const todo = (html: string): string => `<span class="tex-todo">${html}</span>`;

  /** Une commande qui a un sens ; undefined si elle n'en a pas ici, ou pas d'argument. */
  const command = (name: string, args: Arguments, code: boolean): string | undefined => {
    const one = (draw: (text: string) => string | undefined): string | undefined => { const text = args.group(); return text === undefined ? undefined : draw(text); };
    if (Object.hasOwn(TAGS, name)) return one((text) => { const html = prose(text, code || name === "texttt"); return html && `<${TAGS[name]}>${html}</${TAGS[name]}>`; });
    if (/^(?:[cC]ite|(?:[pP]aren|[tT]ext|[aA]uto|[fF]oot|[sS]mart|[sS]uper|full|no)cite)/.test(name)) return cite(name, args);
    if (Object.hasOwn(STATEMENTS, name)) return one((text) => `<em>${STATEMENTS[name]}</em> ${prose(text)}`);
    if (isReference(name)) return one((keys) => reference(name, keys));
    const shown = SHOWN.get(name);
    if (shown) {
      args.option(); args.option();
      const groups: string[] = [];
      for (let text = args.group(); text !== undefined; text = args.group()) { groups.push(text); if (groups.length === Math.abs(shown)) break; }
      return groups.length === Math.abs(shown) ? prose(shown < 0 ? groups[0]! : groups[groups.length - 1]!, code) : undefined;
    }
    switch (name) {
      case "footnote": case "footnotetext": case "thanks": case "marginpar": case "graffito": case "endnote": args.option(); return one(footnote);
      case "url": return one((url) => link(address(url), escapeHtml(address(url))));
      case "href": return one((url) => { const text = args.group(); return link(address(url), text === undefined ? escapeHtml(address(url)) : prose(text, code)); });
      case "path": return one((text) => `<code>${escapeHtml(address(text))}</code>`);
      case "todo": args.option(); return one((text) => todo(prose(text)));
      case "textcolor": args.option(); return one(() => one((text) => todo(prose(text, code))) ?? "");
      case "textsc": case "spacedallcaps": case "spacedlowsmallcaps": return one((text) => `<span class="tex-sc">${prose(text)}</span>`);
      case "enquote": return one((text) => `“${prose(text)}”`);
      case "ensuremath": return one(inlineFormula);
      case "ce": case "chem": return one((text) => text.includes("\x00") ? prose(text) : chemistry(text));
      default: return quantity(name, args);
    }
  };

  /** Le texte d'un groupe. `code` : sans guillemets ni tirets typographiques. */
  function prose(text: string, code = false): string {
    if (nesting >= MAX_NESTING) return escapeHtml(text.replace(/\x00[^\x00]*\x00/g, ""));
    nesting += 1;
    const html = write(text, code);
    nesting -= 1;
    return html;
  }
  function write(text: string, code: boolean): string {
    let html = "", at = 0;
    const special = /[\\{}$~`'\-[&<>"\x00]/g, spaces = /[ \t]*/y, word = /[a-zA-Z]+/y;
    const swallow = (): void => { spaces.lastIndex = at; spaces.exec(text); at = spaces.lastIndex; };
    while (at < text.length) {
      special.lastIndex = at;
      const hit = special.exec(text);
      if (!hit) return html + text.slice(at);
      const start = hit.index, sign = hit[0], next = text[start + 1] ?? "";
      html += text.slice(at, start);
      at = start + 1;
      switch (sign) {
        case "{": {
          const end = groupEnd(text, start);
          if (end > 0) { html += prose(text.slice(at, end - 1), code); at = end; }
          continue;
        }
        case "}": continue; // la fin d'un groupe ouvert plus haut
        case "&": html += "&amp;"; continue;
        case '"': html += "&quot;"; continue;
        case "~": html += "\u00a0"; continue;
        case "<": case ">": case "-": case "`": case "'": {
          const run = code ? sign : sign === "-" && text.startsWith("---", start) ? "---" : next === sign ? sign + sign : sign;
          html += run === "---" ? "—" : run === "--" ? "–" : run === "``" ? "“" : run === "''" ? "”" : run === "<<" ? "«" : run === ">>" ? "»"
            : run === "`" && !code ? "‘" : escapeHtml(run);
          at = start + run.length;
          continue;
        }
        case "\x00": {
          const end = text.indexOf("\x00", at) + 1, kind = text[at];
          if (kind === "M") html += text.slice(start, end);
          else if (kind === "T") html += `<code>${escapeHtml(codes[Number(text.slice(at + 1, end - 1))] ?? "")}</code>`;
          at = end || text.length;
          continue;
        }
        case "$": {
          // Seulement venu d'une macro ou du titre : les autres sont déjà des marques.
          const end = text.indexOf("$", at);
          if (end > at) { html += inlineFormula(text.slice(at, end)); at = end + 1; } else html += "$";
          continue;
        }
        case "[": {
          const end = next === "[" ? text.indexOf("]]", at) : -1;
          if (end > 0) { html += todo(`[[${prose(text.slice(at + 1, end), code)}]]`); at = end + 2; } else html += "[";
          continue;
        }
      }
      if (!/[a-zA-Z]/.test(next)) {
        at = start + 2;
        if (next === "\\") { const tail = /\*?(?:[ \t]*\[[^\][]*\])?/y; tail.lastIndex = at; tail.exec(text); at = tail.lastIndex; html += "<br>"; }
        else if (isAccent(next) && (next !== "." || /[a-zA-Z{\\]/.test(text[at] ?? ""))) html += accent(next);
        else if (/[,;:]/.test(next)) html += "\u2009";
        else if (/[ \n]/.test(next)) html += " ";
        else if (!/[!/@-]/.test(next)) html += /[%#_${}&]/.test(next) ? escapeHtml(next) : "\\" + escapeHtml(next);
        continue;
      }
      word.lastIndex = at;
      const name = word.exec(text)![0], starred = text[word.lastIndex] === "*" ? 1 : 0, macro = context.macros?.[`\\${name}`];
      let silent: number | undefined;
      at = word.lastIndex;
      if (macro !== undefined && expansions < MAX_EXPANSIONS) {
        expansions += 1;
        const args = argumentsAt(text, at), values: string[] = [];
        while (macro.includes(`#${values.length + 1}`)) values.push(args.group() ?? "");
        if (values.length) at = args.at; else swallow();
        const body = macro.replace(/#(\d)/g, (_hash, rank: string) => values[Number(rank) - 1] ?? "");
        // Le corps prend la place de la commande, et la lecture reprend à son début.
        // La marque sépare son dernier mot de la suite.
        text = body + "\x00K\x00" + text.slice(at);
        at = 0;
        continue;
      }
      if (name === "xspace") {
        const rest = /(?:\x00K\x00|\s)*/y;
        rest.lastIndex = at; rest.exec(text);
        if (/[^.,:;!?)\]}{'/~\\-]/.test(text[rest.lastIndex] ?? "")) html += " ";
        at = rest.lastIndex;
      } else if (name.length === 1 && isAccent(name) && /^[ \t]*[{a-zA-Z\\]/.test(text.slice(at, at + 4))) html += accent(name);
      else if (Object.hasOwn(SIGNS, name)) {
        const written = SIGNS[name]!;
        html = (written === ", " ? html.trimEnd() : html) + written;
        swallow();
        if (text.startsWith("{}", at)) at += 2;
      }
      else if (Object.hasOwn(SWITCHES, name)) { swallow(); const rest = prose(text.slice(at), code); return rest ? `${html}<${SWITCHES[name]}>${rest}</${SWITCHES[name]}>` : html; }
      else if ((silent = silentEnd(text, name, at + starred)) !== undefined) {
        const bare = silent === at + starred;
        at = silent;
        if (bare) swallow();
      } else {
        const args = argumentsAt(text, at + starred), drawn = command(name, args, code);
        if (drawn !== undefined) { html += drawn; at = args.at; continue; }
        // Ses arguments restent avec elle ; un vrai texte ne passe pas en code, il la suit.
        let written = "", end = at + starred;
        at = end;
        for (let close = 0; text[at] === "{" || text[at] === "["; at = close) {
          close = groupEnd(text, at);
          if (close < 0) break;
          const inside = text.slice(at + 1, close - 1);
          if (written || inside.trim().split(/\s+/).length > 5) written += " " + prose(inside, code); else end = close;
        }
        html += unsupported(text.slice(start, end)) + written;
      }
    }
    return html;

    /** La lettre qui suit un accent : « e », « {e} », « \i ». */
    function accent(name: string): string {
      swallow();
      let end = at + 1;
      if (text[at] === "{") end = groupEnd(text, at);
      else if (text[at] === "\\") { word.lastIndex = at + 1; end = word.test(text) ? word.lastIndex : at; }
      if (end <= at) return accented(name, "");
      const letters = prose(text.slice(at, end), code);
      at = end;
      return accented(name, letters);
    }
  }
  const inline = (text: string): string => { expansions = nesting = 0; return prose(text).trim(); };

  // Numéros des titres, comme la classe les compte. Un fragment inclus ne sait pas
  // où il commence : le .aux le dit à son premier titre étiqueté ; avant, pas de
  // numéro plutôt qu'un faux.
  const references = context.references ?? {}, figures = numbering(references);
  let chapters = whole && blocks.some((block) => block.type === "h" && block.chapter), letters = false, placed = whole;
  const counts = [0, 0, 0, 0], LEVELS: Record<string, number> = {h1: 0, h2: 1, h3: 2, h4: 3};
  const headingNumber = (block: ReadingBlock & {type: "h"}): string => {
    const level = LEVELS[block.tag];
    if (block.starred || level === undefined || (!level && !block.chapter)) return "";
    if (block.appendix) { letters = placed = true; counts.fill(0); }
    counts[level]! += 1;
    const known = whole ? undefined : /^(?:[A-Z]|\d+)(?:\.\d+)*$/.exec(references[block.label ?? ""] ?? "")?.[0].split(".");
    if (known && (known.length === level || known.length === level + 1)) {
      placed = true; chapters = known.length > level; letters = /[A-Z]/.test(known[0]!);
      known.forEach((part, rank) => { counts[rank + (chapters ? 0 : 1)] = /[A-Z]/.test(part) ? part.charCodeAt(0) - 64 : Number(part); });
    }
    counts.fill(0, level + 1);
    if (block.chapter) figures.restart(placed ? chapterPrefix(counts[0]!, letters) : "");
    if (!placed || level > (numberedDepth ?? context.sectionDepth ?? (chapters ? 2 : 3))) return "";
    const from = chapters ? 0 : 1, top = counts[from]!;
    return [letters && top ? String.fromCharCode(64 + top) : top, ...counts.slice(from + 1, level + 1)].join(".");
  };
  const floating = (name: string, text: string, line: number): string => {
    const {captions, parts, images} = readFloat(text), [kind, button] = floatNames(name);
    // Vraie figure : l'image (vignette du serveur, PDF compris) et « Figure n »
    // devant la légende, numéro du .aux si l'étiquette y est, sinon l'ordre.
    const drawn = kind !== "Figure" ? "" : images.map((image) => {
      const path = image.replace(/\\[a-zA-Z]+/g, (macro) => context.macros?.[macro] ?? macro);
      const candidates = readingImageCandidates(path, context.imageBases || []).map((candidate) => `/thumb?path=${encodeURIComponent(candidate)}&w=1600`);
      return candidates.length ? `<img class="tex-figimg" alt="" draggable="false" data-candidates="${escapeHtml(JSON.stringify(candidates))}">` : "";
    }).join("");
    const numbers = captions.map((caption) =>
      kind === "Figure" && caption.numbered ? `<span class="tex-fignum">Figure ${escapeHtml(figures.next(caption.label))}</span>` : "");
    const words = captions.map((caption, rank) => (rank ? numbers[rank] : "") + inline(flat(caption.text)));
    if (parts.length) words.push(parts.map((part, rank) => `(${String.fromCharCode(97 + rank)}) ${inline(flat(part))}`).join(" "));
    if (!words.length && !drawn) words.push(kind);
    return `<figure class="tex-env${drawn ? " has-image" : ""}" data-line="${line}">${drawn ? `<div class="tex-figimgs">${drawn}</div>` : ""}${numbers[0] ?? ""}${
      words.length ? `<figcaption>${words.join("<br>")}</figcaption>` : ""}<button type="button" data-pdf-line="${line}">Voir ${button} dans le PDF</button></figure>`;
  };
  const listItem = (item: ReadingItem, terms: boolean): string => {
    const label = item.label === undefined ? "" : inline(item.label), first = item.blocks[0];
    const named = label && (terms ? `<strong class="tex-label">${label}</strong> ` : `<span class="tex-label">${label}</span> `);
    const lead = first?.type === "p" && !first.style ? inline(first.text) : undefined;
    const rest = (lead === undefined ? item.blocks : item.blocks.slice(1)).map((block) => blockHtml(block, true)).join("");
    return `<li${label || terms ? ' class="tex-labelled"' : ""} data-line="${item.line}">${named}${lead ?? ""}${rest}</li>`;
  };
  function blockHtml(block: ReadingBlock, nested = false): string {
    // Un bloc d'une liste ne s'ouvre pas à l'édition : seule la liste entière le peut.
    const lines = block.type === "p" || block.type === "code" ? `data-line="${block.line}"${nested ? "" : ` data-line-end="${block.end}"`}` : "";
    switch (block.type) {
      case "h": {
        const number = headingNumber(block), title = inline(block.text);
        return `<${block.tag}${block.chapter ? ' class="tex-chapter"' : ""} data-line="${block.line}"${number && ` data-num="${number}"`}>${title}</${block.tag}>`;
      }
      case "p": {
        const html = inline(block.text), style = block.style ?? (/^(?:\x00K\x00|\s)*\\noindent(?![a-zA-Z])/.test(block.text) ? "tex-flush" : "");
        return html.replace(/<br>/g, "").trim() && `<p${style && ` class="${style}"`} ${lines}>${html}</p>`;
      }
      case "code": return `<p class="tex-verb" ${lines}><code>${escapeHtml(block.text)}</code></p>`;
      case "env": return floating(block.name, block.text, block.line);
      case "list": {
        const items = block.items.map((item) => listItem(item, block.terms)).join("");
        const type = {alph: "a", Alph: "A", roman: "i", Roman: "I"}[block.marker ?? ""] ?? block.marker;
        return block.ordered ? `<ol${type ? ` type="${type}"` : ""}>${items}</ol>` : `<ul>${items}</ul>`;
      }
    }
  }
  const rendered: string[] = [];
  for (const block of blocks) {
    // Le titre s'écrit dans le préambule : c'est sa ligne, si rien ne se lit avant lui.
    const html = blockHtml(block.type === "h" && block.written && !rendered.length ? {...block, line: block.written} : block);
    if (html) rendered.push(html);
  }
  if (footnotes.length) {
    rendered.push(`<section class="tex-notes" aria-label="Notes"><ol>${footnotes.map((note, index) => `<li data-fn="${index + 1}">${note}</li>`).join("")}</ol></section>`);
  }

  const macros = {...MATH_MACROS, ...context.macros};
  const macroKey = JSON.stringify(Object.entries(macros).sort(([a], [b]) => a.localeCompare(b)));
  // KaTeX's global definitions intentionally mutate macro state. Such formulas
  // stay uncached, including any formula that follows them in this document.
  const statefulMath = /\\(?:gdef|def|edef|xdef|let|global)\b/.test(formulas.map((item) => item.source).join("\n") + Object.values(macros).join("\n"));
  let formulaCache = formulaCaches.get(katex);
  if (!formulaCache) { formulaCache = new Map(); formulaCaches.set(katex, formulaCache); }
  const cache = formulaCache;
  let cacheCharacters = [...cache].reduce((total, [key, html]) => total + key.length + html.length, 0);
  return rendered.map((html) => html.replace(/\x00M(\d+)\x00/g, (_mark, index: string) => {
    const item = formulas[Number(index)];
    if (!item) return "";
    const numbered = (formula: string): string => item.number || item.tagged
      ? `<span class="tex-eq${item.tagged ? " tex-eqrows" : ""}">${formula}${item.number ? `<span class="tex-eqno">(${escapeHtml(item.number)})</span>` : ""}</span>` : formula;
    try {
      const key = JSON.stringify([item.display, macroKey, item.source]);
      const cached = statefulMath ? undefined : cache.get(key);
      if (cached !== undefined) return numbered(cached);
      const formula = katex.renderToString(measured(item.source, macros), {displayMode: item.display, throwOnError: false, errorColor: "#e0726a", macros});
      if (!statefulMath && key.length + formula.length <= MAX_FORMULA_CACHE_CHARACTERS) {
        cache.set(key, formula); cacheCharacters += key.length + formula.length;
        while (cacheCharacters > MAX_FORMULA_CACHE_CHARACTERS || cache.size > 2048) {
          const first = cache.keys().next().value!;
          cacheCharacters -= first.length + cache.get(first)!.length;
          cache.delete(first);
        }
      }
      return numbered(formula);
    } catch {
      return `<span class="tex-matherr">${escapeHtml(item.source)}</span>`;
    }
  }));
}

/** Chemins possibles d'une image \includegraphics, depuis chaque dossier de base. */
export function readingImageCandidates(rel: string, bases: readonly string[]): string[] {
  const clean = rel.replace(/^\.\//, "");
  if (!clean) return [];
  const names = /\.(pdf|png|jpe?g|gif|svg|webp)$/i.test(clean) ? [clean] : [".pdf", ".png", ".jpg", ".jpeg"].map(ext => clean + ext);
  const dirs = clean.startsWith("/") ? [""] : bases.map(base => base.replace(/\/+$/, ""));
  const out = new Set<string>();
  for (const dir of dirs) for (const name of names) out.add(dir ? `${dir}/${name}` : name);
  return [...out];
}

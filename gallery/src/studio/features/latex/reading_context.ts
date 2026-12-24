import type {ReadingContext} from "./reading";
import {accented, SIGNS} from "./reading_commands";
import {declaredEnvironments} from "./reading_source";

/** Une thèse : un fichier par section, et le .aux de chacun. */
const MAX_FILES = 300;

/** Balanced groups handle nested BibTeX titles and aux labels without running TeX. */
export function texGroup(text: string, start: number): {value: string; end: number} | null {
  if (text[start] !== "{") return null;
  let depth = 1;
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === "\\") { i++; continue; }
    if (text[i] === "{") depth++;
    if (text[i] === "}" && --depth === 0) return {value: text.slice(start + 1, i), end: i + 1};
  }
  return null;
}
const LETTER = /\\(aa|AA|ae|AE|oe|OE|o|O|l|L|ss|i|j|dh|DH|th|TH)(?![a-zA-Z])(?:\{\}|\s+)?/g;
const ACCENT = /\\(?:([~'`"^=.])\s*|([ckvuHdbr])(?:(?=\{)|\s+))(?:\{([a-zA-Zıȷ])\}|([a-zA-Zıȷ]))/g;
/** « \'{e} », « \c{c} », « {\o} » : la lettre qui s'imprime. */
const letters = (s: string) => s.replace(LETTER, (_whole, name: string) => SIGNS[name]!)
  .replace(ACCENT, (_whole, sign?: string, name?: string, inside?: string, bare?: string) => accented(sign ?? name!, inside ?? bare!));
const bared = (s: string) => s.replace(/\\(?:textit|textbf|emph)\b/g, "").replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
const plain = (s: string) => bared(letters(s));
/** Un titre ou une revue : les signes de LaTeX y deviennent ceux qu'il imprime. */
const words = (s: string) => bared(letters(s).replace(/\\([&%_#$])|~|---?|``|''/g, (sign, escaped?: string) =>
  escaped ?? ({"~": " ", "---": "—", "--": "–", "``": "“", "''": "”"})[sign]!));

export function parseReadingContext(tex: string, bib: string, aux: string): ReadingContext {
  return {citations: citationsIn(bib), ...labelsIn(aux), ...declarationsIn(tex)};
}

function citationsIn(bib: string): NonNullable<ReadingContext["citations"]> {
  const citations: NonNullable<ReadingContext["citations"]> = {};
  const entries = /@\w+\s*\{\s*([^,\s]+)\s*,/g;
  for (let entry = entries.exec(bib); entry; entry = entries.exec(bib)) {
    const group = texGroup(bib, bib.indexOf("{", entry.index));
    if (!group) continue;
    entries.lastIndex = group.end;
    const fields: Record<string, string> = {};
    const field = /([a-zA-Z]+)\s*=\s*/g;
    for (let match = field.exec(group.value); match; match = field.exec(group.value)) {
      const pos = field.lastIndex;
      const nested = texGroup(group.value, pos);
      const quoted = /^"((?:\\.|[^"\\])*)"/.exec(group.value.slice(pos));
      const bare = /^[^,\n]+/.exec(group.value.slice(pos));
      const key = match[1]!.toLowerCase();
      const value = nested?.value ?? quoted?.[1] ?? bare?.[0] ?? "";
      fields[key] = /^(?:author|editor|title|journal|journaltitle|booktitle|publisher)$/.test(key) ? value.trim() : plain(value);
      field.lastIndex = nested?.end ?? pos + (quoted?.[0].length ?? bare?.[0].length ?? 1);
    }
    const authors = (fields.author || fields.editor || "").split(/\s+and\s+/i).filter(Boolean);
    const surname = (author: string) => author.startsWith("{") && author.endsWith("}") ? plain(author) : plain(author.includes(",") ? author.split(",")[0]! : author.split(/\s+/).at(-1)!);
    const names = authors.length > 2 ? `${surname(authors[0]!)} et al.` : authors.map(surname).join(" & ");
    const label = names ? `${names}${fields.year ? ", " + fields.year : ""}` : entry[1]!;
    const doi = fields.doi ? fields.doi.replace(/^https?:\/\/(?:dx\.)?doi\.org\//, "") : undefined;
    const fullName = (author: string) => {
      const clean = plain(author);
      return author.includes(",") && !(author.startsWith("{") && author.endsWith("}")) ? clean.split(",").map(part => part.trim()).reverse().join(" ") : clean;
    };
    citations[entry[1]!] = {label, title: words(fields.title ?? "") || entry[1]!, source: fields.title || undefined, url: doi ? `https://doi.org/${doi}` : fields.url,
      names: names || undefined, year: fields.year || undefined, doi,
      authors: authors.length ? (authors.length > 6 ? `${authors.slice(0, 6).map(fullName).join(", ")} et al.` : authors.map(fullName).join(", ")) : undefined,
      venue: words(fields.journal || fields.journaltitle || fields.booktitle || fields.publisher || "") || undefined};
  }
  return citations;
}

/** « \newlabel{sec:neige}{{2.1}{34}{La neige}{…}} » : numéro, page et titre. */
function labelsIn(aux: string): Required<Pick<ReadingContext, "references" | "places">> {
  const references: Record<string, string> = {}, places: NonNullable<ReadingContext["places"]> = {};
  for (const match of aux.matchAll(/\\newlabel\{([^}]+)\}\{/g)) {
    const outer = texGroup(aux, match.index! + match[0].length - 1);
    const number = outer && texGroup(outer.value, 0), page = number && texGroup(outer.value, number.end), title = page && texGroup(outer.value, page.end);
    if (number?.value) references[match[1]!] = plain(number.value);
    if (page) places[match[1]!] = {page: page.value, title: title?.value ?? ""};
  }
  return {references, places};
}

/** Ce que le document déclare : ses macros (« #1 » y prend l'argument ; celles dont
 *  un argument a une valeur par défaut restent telles quelles), le nom de ses
 *  théorèmes, les dossiers de ses images et jusqu'où ses titres sont numérotés. */
function declarationsIn(tex: string): Pick<ReadingContext, "macros" | "environments" | "imageFolders" | "sectionDepth"> {
  const macros: Record<string, string> = {};
  const command = /\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand)\*?\s*(?:\{\s*(\\[a-zA-Z]+)\s*\}|(\\[a-zA-Z]+))\s*(?:\[\d\]\s*)?(?=\{)|\\def\s*(\\[a-zA-Z]+)(?:#\d)*(?=\{)|\\(DeclareMathOperator\*?)\s*\{?\s*(\\[a-zA-Z]+)\s*\}?\s*(?=\{)/g;
  for (let match = command.exec(tex); match; match = command.exec(tex)) {
    const group = texGroup(tex, command.lastIndex);
    if (!group) continue;
    macros[(match[1] ?? match[2] ?? match[3] ?? match[5])!] = match[4] ? `\\operatorname${match[4].endsWith("*") ? "*" : ""}{${group.value}}` : group.value;
    command.lastIndex = group.end;
  }
  const depth = /\\setcounter\s*\{secnumdepth\}\s*\{(-?\d+)\}/.exec(tex)?.[1];
  const folders = /\\graphicspath\s*\{((?:\s*\{[^{}]*\})+)\s*\}/.exec(tex)?.[1];
  return {
    macros, environments: declaredEnvironments(tex),
    imageFolders: folders ? [...folders.matchAll(/\{([^{}]*)\}/g)].map((folder) => folder[1]!) : [],
    ...(depth ? {sectionDepth: Number(depth)} : {}),
  };
}

/** Ce qu'un .tex apporte au document, et les fichiers qu'il appelle. */
function readTex(text: string) {
  // Un « % \\input{ancien} » ne compte pas ; les lignes gardent leur rang.
  const tex = text.replace(/\\[\s\S]|%.*/g, (part) => part[0] === "%" ? "" : part);
  const labels: Array<{key: string; line: number}> = [];
  let line = 1, seen = 0;
  for (const label of tex.matchAll(/\\label\{([^}]+)\}/g)) {
    for (let next = tex.indexOf("\n", seen); next >= 0 && next < label.index!; next = tex.indexOf("\n", seen)) { line += 1; seen = next + 1; }
    labels.push({key: label[1]!, line});
  }
  const documents = [...tex.matchAll(/\\externaldocument(?:\[([^\]]*)\])?(?:\[[^\]]*\])?\{([^}]+)\}/g)]
    .map((match) => ({prefix: match[1] || "", name: match[2]!}));
  const files = [...tex.matchAll(/\\(bibliography|addbibresource|input|include|subfile)(?:\[[^\]]*\])?\{([^}]+)\}/g)].flatMap((match) => {
    const extension = /^(?:bib|add)/.test(match[1]!) ? ".bib" : ".tex";
    return match[2]!.split(",").map((name) => name.trim()).filter((name) => name && !/[\\#]/.test(name))
      .map((name) => name.endsWith(extension) ? name : name + extension);
  });
  return {labels, documents, files, declared: declarationsIn(tex)};
}

const known = new Map<string, {text: string; facts: unknown}>();
/** Un fichier relu sans changement n'est pas analysé de nouveau : après chaque
 *  enregistrement, seul celui qu'on vient d'écrire l'est. */
function once<T>(path: string, text: string, read: (text: string) => T): T {
  const entry = known.get(path);
  if (entry?.text === text) return entry.facts as T;
  const facts = read(text);
  known.set(path, {text, facts});
  if (known.size > MAX_FILES) known.delete(known.keys().next().value!);
  return facts;
}

/** Keep file contents only while the source revision is unchanged. A failed
 * stat/read is deliberately not cached, so newly created aux/bib files retry. */
export function createReadingContextReader(
  read: (path: string) => Promise<string>,
  revision: (path: string) => Promise<string | null>,
): (path: string) => Promise<string> {
  const cache = new Map<string, {revision: string; text: string}>();
  const pending = new Map<string, Promise<string>>();
  return (path: string): Promise<string> => {
    const existing = pending.get(path);
    if (existing) return existing;
    const task = (async () => {
      const stamp = await revision(path);
      const entry = cache.get(path);
      if (stamp !== null && entry?.revision === stamp) return entry.text;
      cache.delete(path);
      const text = await read(path);
      if (stamp !== null) {
        cache.set(path, {revision: stamp, text});
        if (cache.size > MAX_FILES) cache.delete(cache.keys().next().value!);
      }
      return text;
    })().finally(() => pending.delete(path));
    pending.set(path, task);
    return task;
  };
}

export async function loadReadingContext(root: string, read: (path: string) => Promise<string>, compiledAux?: string): Promise<ReadingContext> {
  const dir = root.slice(0, root.lastIndexOf("/") + 1);
  const resolve = (base: string, rel: string): string => {
    const combined = rel.startsWith("/") ? rel : base + rel;
    const parts: string[] = [];
    for (const part of combined.split("/")) {
      if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
      else if (part === ".." && !combined.startsWith("/")) parts.push(part);
      else if (part && part !== "." && part !== "..") parts.push(part);
    }
    return (combined.startsWith("/") ? "/" : "") + parts.join("/");
  };
  // Prefetch siblings concurrently, but visit them in source order: macro
  // redefinitions and duplicate labels must not depend on disk/network speed.
  const reads = new Map<string, Promise<string>>();
  const waiting: Array<() => void> = [];
  let active = 0;
  const readOnce = (path: string): Promise<string> => {
    let task = reads.get(path);
    if (!task) {
      task = (async () => {
        if (active >= 4) await new Promise<void>(resolve => waiting.push(resolve));
        else active++;
        try {return await read(path);}
        finally {const next = waiting.shift(); if (next) next(); else active--;}
      })();
      // Prefetch can fail before its ordered consumer reaches it.
      void task.catch(() => undefined);
      reads.set(path, task);
    }
    return task;
  };
  const seen = new Set<string>();
  const texts = new Map<string, string>();
  const context: ReadingContext & {macros: Record<string, string>} = {citations: {}, references: {}, places: {}, macros: {}, environments: {}, imageFolders: [], files: texts};
  const aux: Array<ReturnType<typeof labelsIn> & {path: string; prefix: string; external: boolean}> = [];
  const referenceTargets: NonNullable<ReadingContext["referenceTargets"]> = {};
  const visit = async (path: string, depth = 0, prefix = "", external = false): Promise<void> => {
    const key = `${external}:${prefix}:${path}`;
    if (seen.has(key) || seen.size >= MAX_FILES || depth > 5) return;
    seen.add(key);
    const text = await readOnce(path);
    if (text && !external && !path.endsWith(".aux")) texts.set(path, text);
    if (path.endsWith(".bib")) { Object.assign(context.citations!, once(path, text, citationsIn)); return; }
    if (path.endsWith(".aux")) {
      aux.push({...once(path, text, labelsIn), path, prefix, external});
      const children = [...text.matchAll(/\\@input\{([^}]+)\}/g)].map(child => resolve(path.slice(0,path.lastIndexOf("/")+1), child[1]!));
      for (const child of children.slice(0, MAX_FILES - seen.size)) void readOnce(child);
      for (const child of children) await visit(child, depth+1, prefix, external);
      return;
    }
    const {labels, documents, files, declared} = once(path, text, readTex);
    if (!external) {
      Object.assign(context.macros, declared.macros);
      Object.assign(context.environments!, declared.environments);
      context.sectionDepth = declared.sectionDepth ?? context.sectionDepth;
      if (declared.imageFolders!.length) context.imageFolders = declared.imageFolders!.map((folder) => resolve(dir, folder));
    }
    for (const label of labels) {
      const labelKey = prefix + label.key;
      if (!external || !referenceTargets[labelKey]) referenceTargets[labelKey] = {path, line: label.line, ...(external ? {external: true} : {})};
    }
    const base = path.slice(0, path.lastIndexOf("/") + 1);
    // Companion TeX supplies the real source location for SyncTeX.
    const companion = (name: string): string => resolve(dir, name.split("/").at(-1)! + ".tex");
    const prefetch = [...documents.flatMap(({name}) => [resolve(base, name + ".aux"), companion(name)]), ...files.map((name) => resolve(dir, name))];
    for (const child of prefetch.slice(0, Math.max(0, MAX_FILES - reads.size))) void readOnce(child);
    for (const document of documents) {
      await visit(resolve(base, document.name + ".aux"), depth + 1, prefix + document.prefix, true);
      await visit(companion(document.name), depth + 1, prefix + document.prefix, true);
    }
    for (const name of files) {
      // LaTeX part du dossier du document ; `import` et `subfiles`, de celui du fichier.
      const here = resolve(dir, name), beside = resolve(base, name);
      await visit(here === beside || await readOnce(here).catch(() => "") ? here : beside, depth + 1, prefix, external);
    }
  };
  await visit(root);
  await visit(resolve(dir, root.split("/").at(-1)!.replace(/\.tex$/, ".aux")));
  if (compiledAux) await visit(compiledAux);
  // Local labels win over unprefixed external imports, for numbers AND targets.
  for (const chunk of [...aux.filter(a => a.external), ...aux.filter(a => !a.external)]) {
    for (const [key, place] of Object.entries(chunk.places)) context.places![chunk.prefix + key] = place;
    for (const [key, number] of Object.entries(chunk.references)) {
      context.references![chunk.prefix + key] = number;
      const targetKey = chunk.prefix + key;
      if (chunk.external && !referenceTargets[targetKey]) referenceTargets[targetKey] = {path: chunk.path.replace(/\.aux$/, ".tex"), line: 1, external: true};
      if (!chunk.external && referenceTargets[targetKey]?.external) delete referenceTargets[targetKey];
    }
  }
  return {...context, referenceTargets};
}

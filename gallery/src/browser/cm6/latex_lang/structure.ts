/** Une accolade, un environnement ou une formule mal fermés, à l'endroit à corriger. */
export interface StructureIssue {
  from: number;
  to: number;
  message: string;
}

type Kind = "brace" | "env" | "dollar" | "bracket" | "paren";
interface Open {
  kind: Kind;
  /** Nom de l'environnement, ou la marque qui ouvre (`{`, `$`, `\[`). */
  name: string;
  from: number;
  to: number;
  /** Alerte déjà posée sur un `\end` d'un autre nom, qui le fermait peut-être. */
  suspect?: StructureIssue;
}

const TOKEN = /\\(?:[A-Za-z@]+\*?|[^A-Za-z@]|$)|\$\$?|[{}%]|\n[ \t]*(?=\n)/g;
/** Contenu recopié tel quel : ni accolades, ni commentaires, ni formules. */
const RAW_ENVIRONMENT = /^(?:comment|filecontents)\*?$|verbatim|listing|minted|code/i;
/** Leurs arguments décrivent les colonnes : `>{$}c<{$}` n'ouvre pas de formule. */
const COLUMN_ARGUMENTS: Record<string, number> = {
  tabular: 1, array: 1, longtable: 1, supertabular: 1, xtabular: 1, tblr: 1, longtblr: 1, NiceTabular: 1, NiceArray: 1,
  "tabular*": 2, tabularx: 2, tabulary: 2, xltabular: 2, "supertabular*": 2, "xtabular*": 2, "NiceTabular*": 2, NiceTabularX: 2,
};
/** Une macro ouvre souvent ce qu'une autre ferme : on saute les arguments de
 *  ces définitions, le nom compris. */
const DEFINITIONS: Record<string, number> = {
  newcommand: 2, renewcommand: 2, providecommand: 2, DeclareRobustCommand: 2, DeclareMathOperator: 2, newcolumntype: 2,
  NewDocumentCommand: 3, RenewDocumentCommand: 3, ProvideDocumentCommand: 3, DeclareDocumentCommand: 3,
  newenvironment: 3, renewenvironment: 3, lstnewenvironment: 3, newtcolorbox: 2, newtcblisting: 2,
  NewDocumentEnvironment: 4, RenewDocumentEnvironment: 4, ProvideDocumentEnvironment: 4, DeclareDocumentEnvironment: 4,
  AtBeginDocument: 1, AtEndDocument: 1, AtBeginEnvironment: 2, AtEndEnvironment: 2, BeforeBeginEnvironment: 2, AfterEndEnvironment: 2,
  preto: 2, appto: 2, pretocmd: 4, apptocmd: 4, patchcmd: 5, titleformat: 6, tikzset: 1, pgfplotsset: 1, lstset: 1,
};
/** `\def\nom#1[#2]{…}` : du texte quelconque peut séparer le nom du corps. */
const PLAIN_DEFINITION = /^\\[gex]?def$/;
/** `%` y est une lettre : une adresse. */
const ADDRESS = /^\\(?:url|href|path|nolinkurl|burl|hyperimage)$/;
const INLINE_CODE = /^\\(?:[vV]erb|lstinline|mintinline)\*?$/;
/** Condition fermée par `\fi`. Celles qui prennent des accolades
 *  (`\ifthenelse{…}{…}{…}`, `\ifdraft{…}{…}`) n'en ont pas ; `\iff` est une flèche. */
const CONDITIONAL = /^\\if(?!f$)[A-Za-z@]*$/;

/**
 * Accolades, environnements et formules mal fermés de tout le document.
 *
 * L'arbre de la coloration ne sait pas le dire : après une accolade de trop,
 * il ferme `\begin{document}` et accuse le début du document ; et sur une thèse
 * d'un seul fichier, il ne connaît que le début.
 */
export function latexStructureIssues(text: string, limit = 40): StructureIssue[] {
  const issues: StructureIssue[] = [];
  const open: Open[] = [];
  /** Le préambule est fait de définitions : seules ses accolades comptent. */
  let preamble = false;
  /** Environnements ouverts ou fermés par une macro qui en reçoit la moitié :
   *  l'autre moitié est ailleurs dans le texte. */
  const handed = new Set<string>();

  const report = (from: number, to: number, message: string): StructureIssue => {
    const issue = {from, to, message};
    issues.push(issue);
    return issue;
  };
  /** `{$}`, `{\begin{x}[1]}` : une macro reçoit de quoi ouvrir ou fermer. */
  const alone = (from: number, to: number): boolean => text[from - 1] === "{"
    && (text[to] === "}" || (text[to] === "[" && text[argumentEnd(to)] === "}"));
  const lineOf = (offset: number): number => text.slice(0, offset).split("\n").length;
  const nearest = (matches: (item: Open) => boolean): number => {
    for (let index = open.length - 1; index >= 0; index -= 1) if (matches(open[index])) return index;
    return -1;
  };
  const unclosed = ({kind, name, from, to, suspect}: Open): void => {
    if (suspect) {
      const end = /\{([^}]*)\}/.exec(text.slice(suspect.from, suspect.to))?.[1];
      suspect.message = `\\end{${end}} ferme \\begin{${name}}, ouvert à la ligne ${lineOf(from)}`;
      return;
    }
    if (!handed.has(name)) report(from, to, kind === "env" ? `\\begin{${name}} sans \\end{${name}}`
      : kind === "brace" ? "accolade « { » jamais fermée"
        : kind === "dollar" ? `« ${name} » jamais fermé dans ce paragraphe`
          : `\\${kind === "bracket" ? "[ sans \\]" : "( sans \\)"}`);
  };
  /** Ferme `open[index]` : tout ce qui s'est ouvert depuis est resté ouvert. */
  const close = (index: number): void => {
    const [, ...left] = open.splice(index);
    left.forEach(unclosed);
  };
  /** Fin de l'argument `{…}` ou `[…]` ouvert en `from`, ou -1. `literal` : `%` est une lettre. */
  const argumentEnd = (from: number, literal = false): number => {
    const optional = text[from] === "[";
    const mark = /\\[^]|[{}%\]]|\n[ \t]*\n/g;
    mark.lastIndex = from + 1;
    let depth = 1;
    for (let match; (match = mark.exec(text));) {
      const token = match[0];
      if (token === "{") depth += 1;
      else if (token === "}") {
        depth -= 1;
        if (!depth) return optional ? -1 : mark.lastIndex;
      } else if (token === "]") {
        if (optional && depth === 1) return mark.lastIndex;
      } else if (token === "%" && !literal) {
        const end = text.indexOf("\n", mark.lastIndex);
        if (end < 0) return -1;
        mark.lastIndex = end;
      } else if (token[0] === "\n" && optional) return -1;
    }
    return -1;
  };
  /** Passe `groups` arguments `{…}` posés à la suite de `from`, et les options
   *  `[…]` entre eux. S'arrête avant celui qui n'est pas fermé. */
  const skipArguments = (from: number, groups: number, literal = false): number => {
    let at = from;
    while (groups > 0) {
      // Un commentaire ou un saut de ligne les sépare, jamais une ligne vide.
      const gap = /^(?:[ \t]|%[^\n]*\n|\n(?![ \t]*\n))*/.exec(text.slice(at, at + 400))![0].length;
      if (text[at + gap] !== "{" && text[at + gap] !== "[") return at;
      const end = argumentEnd(at + gap, literal);
      if (end < 0) return at;
      if (text[at + gap] === "{") groups -= 1;
      at = end;
    }
    return at;
  };
  /** Passe une définition : `\newcommand{\nom}[1]{…}`, `\newcommand\nom{…}`, `\def\nom#1{…}`. */
  const skipDefinition = (from: number, groups: number, plain: boolean): number => {
    const name = /^\s*(?:\\(?:[A-Za-z@]+\*?|[^A-Za-z@\s]))/.exec(text.slice(from, from + 200))?.[0].length ?? 0;
    const parameters = plain ? /^[^{}%\n]*(?=\{)/.exec(text.slice(from + name, from + name + 400))?.[0].length ?? 0 : 0;
    return skipArguments(from + name + parameters, name ? groups - 1 : groups);
  };
  /** Un `\end{name}` plus loin fermerait-il celui qui est ouvert ici ? */
  const closesLater = (name: string, from: number): boolean => {
    const edge = /\\(begin|end)\s*\{([^{}\n]*)\}/g;
    edge.lastIndex = from;
    let depth = 0;
    for (let match; (match = edge.exec(text));) {
      if (match[2] !== name) continue;
      depth += match[1] === "begin" ? 1 : -1;
      if (depth < 0) return true;
    }
    return false;
  };
  const isConditional = (token: string, to: number): boolean =>
    CONDITIONAL.test(token) && text[to] !== "{" && text[to] !== "[";
  /** Fin de la condition ouverte avant `from` : son `\fi`, ou -1. Avec
   *  `alternative`, son `\else` s'il vient d'abord. Une condition qui ferme une
   *  accolade ouverte avant elle est coupée entre deux arguments : elle ne se
   *  passe pas. */
  const conditionalEnd = (from: number, alternative = false): number => {
    const branch = /\\(?:if[A-Za-z@]*|else(?![A-Za-z@])|fi(?![A-Za-z@])|[^])|[{}]/g;
    branch.lastIndex = from;
    const enclosed = open.some(({kind}) => kind === "brace");
    let depth = 1, braces = 0;
    for (let match; (match = branch.exec(text));) {
      const token = match[0];
      if (token === "{") braces += 1;
      else if (token === "}") { if (enclosed && !braces) return -1; braces -= 1; }
      else if (token === "\\else") { if (alternative && depth === 1) return branch.lastIndex; }
      else if (token === "\\fi") depth -= 1;
      else if (isConditional(token, branch.lastIndex)) depth += 1;
      if (!depth) return branch.lastIndex;
    }
    return -1;
  };

  TOKEN.lastIndex = 0;
  for (let match; issues.length < limit && (match = TOKEN.exec(text));) {
    const token = match[0], from = match.index, to = TOKEN.lastIndex;
    if (token === "%") {
      const end = text.indexOf("\n", to);
      if (end < 0) break;
      TOKEN.lastIndex = end;
    } else if (token === "{") {
      open.push({kind: "brace", name: token, from, to});
    } else if (token === "}") {
      const index = nearest(({kind}) => kind === "brace");
      const inside = open.slice(index + 1).find(({kind}) => kind === "env");
      if (index < 0 || (inside && closesLater(inside.name, to))) report(from, to, "accolade « } » de trop");
      else close(index);
    } else if (token[0] === "\n" || token === "\\par") {
      // Une formule dans le texte ne passe pas un paragraphe.
      const index = nearest(({kind}) => kind !== "brace");
      if (index >= 0 && (open[index].kind === "dollar" || open[index].kind === "paren")) unclosed(open.splice(index, 1)[0]);
    } else if (token[0] === "$") {
      if (preamble || alone(from, to)) continue;
      const last = open[open.length - 1];
      if (last?.kind === "dollar" && last.name === token) open.pop();
      else if (last?.kind === "dollar" && token === "$$") open[open.length - 1] = {kind: "dollar", name: "$", from: from + 1, to};
      else if (last?.name === "$$") { open.pop(); TOKEN.lastIndex = from + 1; }
      else open.push({kind: "dollar", name: token, from, to});
    } else if (token === "\\[" || token === "\\(") {
      if (!preamble) open.push({kind: token === "\\[" ? "bracket" : "paren", name: token, from, to});
    } else if (token === "\\]" || token === "\\)") {
      if (preamble) continue;
      const index = nearest(({kind}) => kind === (token === "\\]" ? "bracket" : "paren"));
      if (index < 0) report(from, to, token === "\\]" ? "\\] sans \\[" : "\\) sans \\(");
      else close(index);
    } else if (token === "\\begin" || token === "\\end") {
      const argument = /^\s*\{([^{}\n]*)\}/.exec(text.slice(to, to + 200));
      if (!argument || argument[1].includes("#")) continue;
      const name = argument[1].trim(), after = to + argument[0].length;
      TOKEN.lastIndex = after;
      if (name === "document" && token === "\\begin") {
        preamble = false;
        open.splice(0).forEach(unclosed);
      } else if (preamble) continue;
      if (alone(from, after)) { handed.add(name); continue; }
      if (token === "\\begin") {
        const item: Open = {kind: "env", name, from, to: after};
        if (RAW_ENVIRONMENT.test(name)) {
          const end = text.indexOf(`\\end{${name}}`, after);
          // Tout ce qui suit est du texte brut : rien d'autre à en dire.
          if (end < 0) { unclosed(item); open.length = 0; break; }
          TOKEN.lastIndex = end + name.length + 6;
          continue;
        }
        open.push(item);
        TOKEN.lastIndex = skipArguments(after, COLUMN_ARGUMENTS[name] ?? 0);
        continue;
      }
      const index = nearest((item) => item.kind === "env" && item.name === name);
      if (index >= 0) {
        close(index);
        if (name === "document") break;
        continue;
      }
      if (handed.has(name)) continue;
      const issue = report(from, after, `\\end{${name}} sans \\begin{${name}}`);
      const around = open[nearest(({kind}) => kind === "env")];
      if (around && !around.suspect) around.suspect = issue;
    } else if (PLAIN_DEFINITION.test(token) || Object.hasOwn(DEFINITIONS, token.replace(/^\\|\*$/g, ""))) {
      TOKEN.lastIndex = skipDefinition(to, DEFINITIONS[token.replace(/^\\|\*$/g, "")] ?? 2, PLAIN_DEFINITION.test(token));
    } else if (ADDRESS.test(token)) {
      TOKEN.lastIndex = skipArguments(to, 1, true);
    } else if (INLINE_CODE.test(token)) {
      const start = to + /^\s*(?:\[[^\]\n]*\]\s*)?/.exec(text.slice(to, to + 400))![0].length;
      const code = token.startsWith("\\mint") ? skipArguments(start, 1) : start;
      const delimiter = text[code] ?? "\n";
      if (delimiter === "{" && !/^\\[vV]erb/.test(token)) { TOKEN.lastIndex = skipArguments(code, 1, true); continue; }
      const line = text.indexOf("\n", code), end = delimiter === "\n" ? -1 : text.indexOf(delimiter, code + 1);
      if (end >= 0 && (line < 0 || end < line)) TOKEN.lastIndex = end + 1;
      else if (!preamble) { report(from, to, `${token} sans fin sur sa ligne`); if (line < 0) break; TOKEN.lastIndex = line; }
    } else if (token === "\\documentclass" || token === "\\documentstyle") {
      preamble = !open.length;
    } else if (token === "\\iffalse" && !alone(from, to)) {
      const end = conditionalEnd(to, true);
      if (end >= 0) TOKEN.lastIndex = end;
    } else if (token === "\\newif" || token === "\\let") {
      TOKEN.lastIndex = to + /^(?:\s*=?\s*\\[A-Za-z@]+){0,2}/.exec(text.slice(to, to + 200))![0].length;
    } else if (token === "\\else" || token === "\\or") {
      // Une condition se lit comme si elle était vraie : ses deux branches
      // ouvrent souvent chacune ce qu'un seul `\end` ferme plus loin.
      const end = conditionalEnd(to);
      if (end >= 0) TOKEN.lastIndex = end;
    } else if (token === "\\endinput" && !open.some(({kind}) => kind === "brace")) break;
  }
  // Arrêté en route par la limite : ce qui reste ouvert se ferme peut-être plus loin.
  if (issues.length < limit) open.forEach(unclosed);
  return issues.sort((a, b) => a.from - b.from).slice(0, limit);
}

/** Ce que les commandes LaTeX écrivent dans la Lecture : signes, accents, unités,
 *  et celles qui ne font que de la mise en page. */

import {argumentsAt} from "./reading_source";

const names = (list: string): string[] => list.trim().split(/\s+/);
const table = (entries: Array<[string, number]>): ReadonlyMap<string, number> => new Map(entries);
const taking = (count: number, list: string): Array<[string, number]> => names(list).map((name): [string, number] => [name, count]);

export const escapeHtml = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Commandes qui habillent leur argument. */
export const TAGS: Record<string, string> = {
  textbf: "strong", emph: "em", textit: "em", textsl: "em", texttt: "code", underline: "u", uline: "u",
  textsuperscript: "sup", up: "sup", textsubscript: "sub", sout: "s", st: "s", deleted: "s", DIFdel: "s",
};
/** Déclarations : elles valent jusqu'à la fin de leur groupe. */
export const SWITCHES: Record<string, string> = {
  bf: "strong", bfseries: "strong", it: "em", itshape: "em", em: "em", sl: "em", slshape: "em", tt: "code", ttfamily: "code",
};

/** Commandes sans argument, et ce qu'elles impriment. */
export const SIGNS: Record<string, string> = {
  LaTeX: "LaTeX", LaTeXe: "LaTeX2ε", TeX: "TeX", BibTeX: "BibTeX", XeLaTeX: "XeLaTeX", LuaLaTeX: "LuaLaTeX", pdfLaTeX: "pdfLaTeX",
  ldots: "…", dots: "…", textellipsis: "…", textendash: "–", textemdash: "—", textbullet: "•", textperiodcentered: "·",
  quad: "\u2003", qquad: "\u2003\u2003", enspace: "\u2002", thinspace: "\u2009", nobreakspace: "\u00a0", space: " ", hfill: " ",
  par: "<br>", newline: "<br>", and: ", ", sep: ", ", slash: "/", textvisiblespace: "␣",
  textquoteleft: "‘", textquoteright: "’", textquotedblleft: "“", textquotedblright: "”", textquotesingle: "'", lq: "‘", rq: "’",
  guillemotleft: "«", guillemotright: "»", guillemetleft: "«", guillemetright: "»", og: "«\u00a0", fg: "\u00a0»",
  textdegree: "°", degree: "°", textcelsius: "°C", textmu: "µ", textmicro: "µ", texttimes: "×", textpm: "±", textminus: "−",
  textonehalf: "½", textrightarrow: "→", textleftarrow: "←", textless: "&lt;", textgreater: "&gt;", textbar: "|", textbackslash: "\\",
  textbraceleft: "{", textbraceright: "}", textasciitilde: "~", textasciicircum: "^", textunderscore: "_", textdollar: "$",
  textregistered: "®", texttrademark: "™", textcopyright: "©", copyright: "©", texteuro: "€", euro: "€", pounds: "£",
  S: "§", P: "¶", dag: "†", ddag: "‡", textdagger: "†", checkmark: "✓", permil: "‰", textperthousand: "‰",
  aa: "å", AA: "Å", ae: "æ", AE: "Æ", oe: "œ", OE: "Œ", o: "ø", O: "Ø", l: "ł", L: "Ł", ss: "ß", i: "ı", j: "ȷ", dh: "ð", DH: "Ð", th: "þ", TH: "Þ",
  ier: "<sup>er</sup>", iere: "<sup>re</sup>", ieme: "<sup>e</sup>", iemes: "<sup>es</sup>", no: "n<sup>o</sup>\u00a0", No: "N<sup>o</sup>\u00a0",
};

/** Mise en page : rien à lire. Avec leur nombre d'arguments. */
export const SILENT = table([
  ...taking(0, `noindent indent centering center raggedright raggedleft justifying relax protect ignorespaces unskip leavevmode null strut sloppy
    fussy bigskip medskip smallskip smallbreak medbreak bigbreak break nobreak allowbreak linebreak nolinebreak nopagebreak goodbreak samepage flushbottom
    raggedbottom tiny scriptsize footnotesize small normalsize large Large LARGE huge Huge selectfont normalfont rmfamily sffamily mdseries upshape
    scshape rm sf sc singlespacing onehalfspacing doublespacing begingroup endgroup bgroup egroup linenumbers nolinenumbers onecolumn twocolumn
    FloatBarrier phantomsection hrule hline toprule midrule bottomrule hrulefill dotfill footnotemark printglossary printglossaries printnoidxglossary
    printbibheading makeindex makeglossaries today else fi newpage clearpage boldmath unboldmath frenchspacing nonfrenchspacing maketitle balance pause titlepage qed qedhere
    listofalgorithms printacronyms printnomenclature lstlistoflistings`),
  ...taking(1, `vspace hspace thispagestyle pagestyle pagenumbering label linespread selectlanguage usepackage RequirePackage documentclass hypersetup
    geometry captionsetup graphicspath index nocite color enlargethispage stepcounter refstepcounter hyphenation markright phantom hphantom vphantom
    glsadd addbibresource externaldocument includeonly usetikzlibrary tikzset pgfplotsset sisetup lstset theoremstyle bibliographystyle bibliography
    typeout newlength newcounter newif AtBeginDocument AtEndDocument ProvidesFile setmainfont setsansfont setmonofont setmathfont column
    runningtitle runningauthor runninghead received pubdiscuss revised accepted published firstpage orcid`),
  ...taking(2, "setcounter addtocounter setlength addtolength markboth rule pdfbookmark fontsize settowidth nomenclature numberwithin PassOptionsToPackage PassOptionsToClass"),
  ...taking(3, "addcontentsline definecolor"),
]);
/** Longueurs à l'ancienne : « \parindent 0pt », « \vskip 1em plus 1fil ». */
const LENGTH = /^(?:[vh]skip|kern|parindent|parskip|baselineskip|leftskip|rightskip|topskip|tolerance|hyphenpenalty|exhyphenpenalty|penalty|(?:left|right)skip)$/;
const LENGTH_VALUE = /\s*=?\s*-?[\d.,]*\s*(?:(?:true\s*)?(?:pt|cm|mm|in|em|ex|bp|pc)|\\[a-zA-Z]+)?(?:\s*(?:plus|minus)\s*[\d.]+\s*(?:pt|cm|mm|in|em|ex|fil+))*/y;

/** Où finissent les arguments d'une commande qui n'écrit rien ; `undefined` pour
 *  les autres. `at` : la fin de son nom. */
export function silentEnd(text: string, name: string, at: number): number | undefined {
  if (LENGTH.test(name)) { LENGTH_VALUE.lastIndex = at; LENGTH_VALUE.exec(text); return LENGTH_VALUE.lastIndex; }
  const count = SILENT.get(name);
  if (count === undefined) return undefined;
  const args = argumentsAt(text, at);
  if (count || /^(?:footnotemark|(?:no)?(?:line|page)break|print)/.test(name)) args.option();
  // « \setlength\parindent{0pt} » : le premier argument sans accolades.
  for (let rank = 0; rank < count; rank += 1) if (args.group() === undefined) { const bare = /\s*\\[a-zA-Z@]+/y; bare.lastIndex = args.at; if (bare.test(text)) args.at = bare.lastIndex; }
  return args.at;
}

/** Commandes dont le texte se lit tel quel, avec leur nombre d'arguments : le
 *  dernier se montre ; négatif, c'est le premier. */
export const SHOWN = table([
  ...taking(1, `mbox hbox text textrm textsf textmd textup textnormal makebox framebox fbox centerline uppercase lowercase MakeUppercase MakeLowercase
    caption author authors date affil Affil affiliation address institute keywords email correspondence nolinkurl hl added DIFadd subtitle dedicatory
    opening closing signature hologo
    gls Gls glspl Glspl glsxtrshort glsxtrlong ac Ac acs acl acf acp acrshort acrlong acrfull
    fnm sur orgdiv orgname orgaddress city country postcode state street hyperref`),
  ...taking(2, "captionof parbox colorbox raisebox scalebox rotatebox foreignlanguage hyperlink hypertarget"),
  ...taking(3, "fcolorbox resizebox multicolumn"),
  ["texorpdfstring", -2], ["replaced", -2],
]);
/** Déclarations de fin d'article : la classe écrit leur titre elle-même (Copernicus). */
export const STATEMENTS: Record<string, string> = {
  codeavailability: "Code availability.", dataavailability: "Data availability.", codedataavailability: "Code and data availability.",
  sampleavailability: "Sample availability.", videosupplement: "Video supplement.", authorcontribution: "Author contributions.",
  competinginterests: "Competing interests.", disclaimer: "Disclaimer.",
};

/** Commandes qui citent une étiquette, et celles qui en citent plusieurs. */
export const isReference = (command: string): boolean => /^(?:(?:eq|auto|v|V|sub|labelc|name|page|pretty|c|C)?ref)$/.test(command);
export const referredKeys = (command: string, keys: string): string[] =>
  (/^(?:label)?cref$/i.test(command) ? keys.split(",") : [keys]).map((key) => key.trim());
/** \cref et \autoref écrivent aussi le nom de ce qu'ils citent, lu dans l'étiquette. */
const NAMED: ReadonlyArray<[RegExp, string, string]> = [
  [/^(?:fig|figure)s?:/i, "fig.", "Figure"], [/^(?:tab|table|tbl)s?:/i, "table", "Table"], [/^(?:eq|eqn|equation)s?:/i, "eq.", "Equation"],
  [/^(?:sec|section|ssec|subsec)s?:/i, "section", "Section"], [/^(?:ch|chap|chapter)s?:/i, "chapter", "Chapter"],
];
/** « 3 » → « 3 » pour \ref, « (3) » pour \eqref, « fig. 3 » pour \cref{fig:…}. */
export function referenceText(command: string, key: string, number: string): string {
  const named = /^(?:[cC]ref|autoref)$/.test(command) ? NAMED.find(([label]) => label.test(key)) : undefined;
  const shown = command === "eqref" || (named?.[1] === "eq." && command !== "autoref") ? `(${number})` : number;
  if (!named) return shown;
  return `${command === "cref" || (command === "autoref" && /^[sc]/.test(named[1])) ? named[1] : named[2]}\u00a0${shown}`;
}

const ACCENTS: Record<string, string> = {
  "'": "\u0301", "`": "\u0300", "^": "\u0302", '"': "\u0308", "~": "\u0303", "=": "\u0304", ".": "\u0307",
  c: "\u0327", k: "\u0328", v: "\u030c", u: "\u0306", H: "\u030b", d: "\u0323", b: "\u0331", r: "\u030a",
};
export const isAccent = (name: string): boolean => Object.hasOwn(ACCENTS, name);
/** « e » et « ' » → « é ». Seul, « \^{} » écrit son signe. */
export function accented(name: string, letters: string): string {
  if (!letters) return /[\^~`'"]/.test(name) ? escapeHtml(name) : "";
  return letters.replace("ı", "i").replace("ȷ", "j").replace(/^(?:<[^>]*>)*[^<&]/, (first) => first + ACCENTS[name]!).normalize("NFC");
}

const UNITS: Record<string, string> = {
  metre: "m", meter: "m", second: "s", gram: "g", kilogram: "kg", kelvin: "K", celsius: "°C", degreeCelsius: "°C", joule: "J", watt: "W", pascal: "Pa",
  mole: "mol", percent: "%", hour: "h", minute: "min", day: "d", degree: "°", hertz: "Hz", newton: "N", volt: "V", ampere: "A", candela: "cd",
  bar: "bar", litre: "L", liter: "L", hectare: "ha", tonne: "t", steradian: "sr", radian: "rad", arcminute: "′", arcsecond: "″", year: "yr",
};
/** Collés à ce qui les suit, ou à ce qui les précède. */
const PREFIXES: Record<string, string> = {
  pico: "p", nano: "n", micro: "µ", milli: "m", centi: "c", deci: "d", hecto: "h", kilo: "k", mega: "M", giga: "G", tera: "T", per: "/",
};
const SUFFIXES: Record<string, string> = {squared: "²", cubed: "³"};
const powers = (digits: string): string => digits.replace(/[-+\d]/g, (sign) => sign === "-" ? "⁻" : sign === "+" ? "⁺" : "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(sign)]!);

/** Une unité de siunitx : « \watt\per\metre\squared » ou « W.m^{-2} ». */
export function unitText(source: string): string {
  let unit = false;
  return escapeHtml(source)
    .replace(/\\(square|cubic)\s*((?:\\(?:pico|nano|micro|milli|centi|deci|hecto|kilo|mega|giga|tera)\s*)?\\[a-zA-Z]+)/g,
      (_m, size: string, squared: string) => `${squared}\\${size === "square" ? "squared" : "cubed"}`)
    .replace(/(?:\\tothe\s*|\^\s*)(?:\{([-+\d]+)\}|([-+]?\d+))/g, (_m, group?: string, digits?: string) => powers(group ?? digits ?? ""))
    .replace(/\\([a-zA-Z]+)\s*/g, (command, name: string) => {
      const before = unit && !Object.hasOwn(SUFFIXES, name) && name !== "per" ? "\u2009" : "";
      unit = !Object.hasOwn(PREFIXES, name);
      // Les abréviations de siunitx portent leur propre nom : \km, \hPa, \um.
      return before + (UNITS[name] ?? PREFIXES[name] ?? SUFFIXES[name] ?? (/^[a-zA-Z]{1,3}$/.test(name) ? name.replace(/^u(?=[a-zA-Z]$)/, "µ") : command));
    })
    .replace(/~|\\[,;: ]/g, "\u2009").replace(/([^\d.\s])\.(?=[^\d.\s])/g, "$1\u2009").replace(/[{}]/g, "");
}
/** Un nombre de siunitx : « 1.5e-3 » → « 1.5 × 10⁻³ ». */
export const numberText = (source: string): string => escapeHtml(source.trim()).replace(/\s*(?:\+-|\\pm(?![a-zA-Z]))\s*/g, " ± ")
  .replace(/^-(?=[\d.])/, "−").replace(/(\d)\s*x\s*(?=\d)/g, "$1 × ")
  .replace(/(\d?)[eE]([-+]?\d+)/g, (_m, digit: string, exponent: string) => `${digit}${digit ? " × " : ""}10${powers(exponent.replace("+", ""))}`);
/** « 30;15 » → « 30°15′ ». */
export const angleText = (source: string): string => source.split(";").map((part, rank) => part.trim() && numberText(part) + "°′″"[rank]).join("");

/** Une mesure de siunitx ; undefined si ce n'en est pas une, ou s'il lui manque un argument. */
export function quantity(name: string, args: ReturnType<typeof argumentsAt>): string | undefined {
  const kind = /^(?:(SI|qty)|(si|unit)|num|(ang)|(SI|qty|num)(range|list))$/.exec(name);
  if (!kind) return undefined;
  args.option();
  const first = args.group();
  if (first === undefined) return undefined;
  if (kind[2]) return unitText(first);
  if (kind[3]) return angleText(first);
  const last = kind[5] === "range" ? args.group() : "", unit = kind[1] || (kind[4] && kind[4] !== "num") ? args.group() : "";
  if (last === undefined || unit === undefined) return undefined;
  const each = (kind[5] === "range" ? [first, last] : kind[5] ? first.split(";") : [first]).map((value) => numberText(value) + (unit && " " + unitText(unit)));
  return kind[5] === "range" ? each.join(" to ") : each.length > 1 ? `${each.slice(0, -1).join(", ")} and ${each[each.length - 1]}` : each[0];
}

/** Ce qu'on lit d'un bout de page. */
export const plainText = (html: string): string => html.replace(/<[^>]*>/g, "")
  .replace(/&(?:lt|gt|quot|amp);/g, (sign) => ({"&lt;": "<", "&gt;": ">", "&quot;": '"'})[sign] ?? "&");

/** mhchem et \chem, pour ce qu'on en écrit dans un texte : « H2O », « SO4^2- ». */
export const chemistry = (source: string): string => escapeHtml(source).replace(/&lt;-+&gt;/g, "⇄").replace(/-+&gt;/g, "→")
  .replace(/\^\s*(?:\{([^{}]*)\}|(\d*[-+]|\d+))/g, (_m, group?: string, charge?: string) => `<sup>${group ?? charge ?? ""}</sup>`)
  .replace(/_\s*(?:\{([^{}]*)\}|(\w))/g, (_m, group?: string, digit?: string) => `<sub>${group ?? digit ?? ""}</sub>`)
  .replace(/([A-Za-z)\]])(\d+)/g, "$1<sub>$2</sub>").replace(/([A-Za-z\d)\]]|<\/sub>)([-+])(?=\s|$)/g, "$1<sup>$2</sup>").replace(/[{}]/g, "");

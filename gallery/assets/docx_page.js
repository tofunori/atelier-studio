// Generated from gallery/src/browser/docx_page.ts; edit the TypeScript source.
// Les pages d'un document Word : le numéro que porte chaque feuille, et le menu
// « Page » qui les tourne et règle leurs marges.
//
// Une section peut recompter ses pages, les écrire en chiffres romains, ou
// commencer sur une page paire ou impaire. Word laisse alors une page blanche à
// l'impression ; l'écran ne la montre pas, seul le numéro la compte.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxPage = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxPageApi);

/** Ce qui compte les pages d'une section. `start` : où elle commence, si ce n'est
 *  pas sur la feuille suivante ; `first` : le numéro de sa première page, s'il ne
 *  suit pas celui d'avant ; `format` : comment ils s'écrivent (`lowerRoman`…). */










/** Les paragraphes que règle le menu, du rang `from` au rang `to` ; sans `to`,
 *  jusqu'à la fin ; sans `from`, tout le document. `fresh` : ce qui suit le
 *  document fini, sur une page qu'on commence. */


/** Ce qu'on demande aux pages ; ce qui manque ne change pas. Marges en points ;
 *  un numéro toutes les `every` lignes, aucun à 0. */


/** Une rangée du menu, comme `showMenu` les lit. */


/** Ce que le panneau prête au menu « Page ». */
















function createDocxPageApi() {
  "use strict";
  const ROMAN                     = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
  function roman(n        )         {
    let out = "";
    for (const [v, s] of ROMAN) while (n >= v) { out += s; n -= v; }
    return out;
  }
  /** Comme Word : A à Z, puis AA, BB… */
  const letter = (n        ) => String.fromCharCode(65 + (n - 1) % 26).repeat(Math.ceil(n / 26));
  function written(n        , format         )         {
    if (n < 1) return String(n);
    switch (format) {
      case "upperRoman": return roman(n);
      case "lowerRoman": return roman(n).toLowerCase();
      case "upperLetter": return letter(n);
      case "lowerLetter": return letter(n).toLowerCase();
      case "numberInDash": return `- ${n} -`;
      default: return String(n);
    }
  }
  /** Le numéro que porte chaque feuille ; `of` : la section de chacune. */
  function folios(of                   , sects                        )           {
    const out           = [];
    let n = 0;
    for (let k = 0; k < of.length; k++) {
      const s = sects[of[k]];
      n++;
      if (!k || of[k] !== of[k - 1]) {
        if (s.first !== undefined) n = s.first;
        if ((s.start === "evenPage" && n % 2) || (s.start === "oddPage" && !(n % 2))) n++;
      }
      out.push(written(n, s.format));
    }
    return out;
  }

  // ---- ce que règle le menu
  const inFlow = (m     , idx        ) => { const p = m.paragraphs[idx]; return !!p && !p.story && !p.cell; };
  /** Le dernier paragraphe du corps : les notes, les en-têtes et les pieds viennent après lui. */
  function bodyEnd(m     )         {
    let k = m.paragraphs.length - 1;
    while (k > 0 && m.paragraphs[k].story) k--;
    return k;
  }
  /** Ce qu'on peut régler d'où l'on est, le plus proche d'abord. */
  function scopes(m     , sel            )                  {
    const all                = { name: "Tout" };
    const p = sel && m.paragraphs[sel.a.idx];
    if (!sel || !p || p.story) return [all];
    const { a, b } = sel, end = bodyEnd(m), out                  = [];
    // Finie au tout début d'un paragraphe (triple clic), une sélection ne le prend pas.
    const last = Math.min(end, b.off === 0 && b.idx > a.idx ? b.idx - 1 : b.idx);
    const table = (k        ) => { const c = m.paragraphs[k].cell; return Array.isArray(c) ? c[0] : -1; };
    if (table(a.idx) >= 0 && table(a.idx) === table(last)) out.push({ name: "Ce tableau", from: a.idx, to: last });
    else if (last > a.idx) out.push({ name: "La sélection", from: a.idx, to: last });
    else if (p.figure || (p.legend?.label && p.legend.kind === "figure")) out.push({ name: "Cette figure", from: a.idx, to: a.idx });
    else if (p.legend?.label && p.legend.kind === "table") out.push({ name: "Ce tableau", from: a.idx, to: a.idx });
    else if ((m.sections?.length ?? 0) > 1) {
      const k = Math.max(0, m.sections .findIndex((s) => s.last >= a.idx));
      out.push({ name: "Cette section", from: k ? m.sections [k - 1].last + 1 : 0, to: Math.min(end, m.sections [k].last) });
    }
    // Au bout d'un paragraphe, la suite est le paragraphe d'après.
    const done = inFlow(m, last) && !!p.text && b.idx === last && b.off >= Array.from(m.paragraphs[last].text).length;
    out.push({ name: "D'ici à la fin", ...(!done || last > a.idx ? { from: a.idx } : last < end ? { from: last + 1 } : { from: last, fresh: true }) });
    out.push(all);
    return out;
  }
  /** Les pages de cette portée. */
  function pagesOf(m     , { from = 0, to = Infinity }               )          {
    if (!m.sections?.length) return m.page ? [m.page] : [];
    return m.sections.filter((s, k) => s.last >= from && (k ? m.sections [k - 1].last + 1 : 0) <= to).map((s) => s.page);
  }
  /** Leur sens ; vide : elles n'ont pas le même. */
  function facing(pages         )                              {
    const wide = pages.map((p) => p.width > p.height);
    return !wide.length || wide.some((w) => w !== wide[0]) ? "" : wide[0] ? "paysage" : "portrait";
  }
  /** Les marges toutes faites de Word, en centimètres : haut et bas, puis les côtés. */
  const MARGINS                                                = [["Normales", 2.54, 2.54], ["Étroites", 1.27, 1.27], ["Moyennes", 2.54, 1.91], ["Larges", 2.54, 5.08]];
  const inPoints = (cm        ) => Math.round((cm / 2.54) * 1440) / 20;
  const near = (a        , b        ) => Math.abs(a - b) < 0.5;

  // ---- le menu
  function mount(host              ) {
    /** La portée choisie, dans le menu ouvert, et ses paragraphes s'ils changent de rang d'ici le clic. */
    let at                = { name: "Tout" }, live = new Map                                    ();
    const now = () => live.get(at)?.() || at;
    /** Une feuille et ses lignes de texte, au trait des icônes. */
    const sheet = (w        , h        , rows          ) => `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">`
      + `<rect x=".75" y=".75" width="${w - 1.5}" height="${h - 1.5}" rx="1.25"/>${rows.map((y) => `<path d="M4 ${y}H${w - 4}"/>`).join("")}</svg>`;
    const drawn = { portrait: sheet(22, 30, [6.75, 11.75, 16.75]), paysage: sheet(30, 22, [6.75, 11.75]) };
    /** Où elle s'applique, puis le sens des feuilles. */
    function face(row             , m     , list                 ) {
      row.className = "mi-row pg-set";
      const seg = document.createElement("div"), ways = document.createElement("div");
      seg.className = "porte";
      ways.className = "pg-ways";
      for (const [el, name] of [[seg, "Pages à régler"], [ways, "Sens des feuilles"]]         ) {
        el.setAttribute("role", "radiogroup");
        el.setAttribute("aria-label", name);
      }
      const radio = (cls        , html        , go            ) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `mi ${cls}`;
        b.innerHTML = html;
        b.setAttribute("role", "radio");
        b.addEventListener("mousedown", (e) => e.preventDefault());
        b.addEventListener("click", go);
        return b;
      };
      const parts = list.map((s) => radio("porte-b", s.name, () => { at = s; say(); }));
      const tiles = (["portrait", "paysage"]         ).map((way) => radio(`pg-way ${way}`, `${drawn[way]}${way === "portrait" ? "Portrait" : "Paysage"}`, () => {
        host.closeMenu();
        if (facing(pagesOf(m, at)) !== way) host.setup(now(), { landscape: way === "paysage" });
      }));
      const say = () => {
        const way = facing(pagesOf(m, at));
        parts.forEach((b, k) => b.setAttribute("aria-checked", String(list[k] === at)));
        tiles.forEach((b) => b.setAttribute("aria-checked", String(b.classList.contains(way || "ni"))));
      };
      say();
      seg.append(...parts);
      ways.append(...tiles);
      row.replaceChildren(seg, ways);
    }
    const cm = (n        ) => n.toFixed(2).replace(".", ",");
    function margins(m     )         {
      const pages = pagesOf(m, at);
      return MARGINS.map(([label, ends, sides]) => {
        const want = { top: inPoints(ends), bottom: inPoints(ends), left: inPoints(sides), right: inPoints(sides) };
        const on = !!pages.length && pages.every((p) => (Object.keys(want)          ).every((k) => near(p[k], want[k])));
        return {
          label, on, html: `<span>${label}</span>${host.hint(ends === sides ? `${cm(ends)} cm` : `${cm(ends)} et ${cm(sides)} cm`)}`,
          run: () => { if (!on) host.setup(now(), { margins: want }); },
        };
      });
    }
    /** Les numéros de ligne. Ils vont à tout le document, quelle que soit la portée : partir
     *  d'ici demanderait une page neuve, et les lignes d'un tableau n'en ont pas. */
    function lines(m     )         {
      const all                = { name: "Tout" }, set = pagesOf(m, all).map((p) => p.line_numbers);
      const row = (label        , ask                                   , is                                      )       => {
        const on = !!set.length && set.every(is);
        return { label, on, run: () => { if (!on) host.setup(all, { lines: ask }); } };
      };
      return [
        row("Aucun", { every: 0 }, (l) => !l),
        row("En continu", { per_page: false }, (l) => l?.restart === "continuous"),
        row("Repartir à chaque page", { per_page: true }, (l) => l?.restart === "newPage"),
        { label: "", sep: true },
        row("Toutes les lignes", { every: 1 }, (l) => l?.count_by === 1),
        row("Toutes les cinq lignes", { every: 5 }, (l) => l?.count_by === 5),
      ];
    }
    function items()         {
      const m = host.model(), sel = host.selection(), off = host.locked() || !m?.page;
      const list = m ? scopes(m, sel) : [{ name: "Tout" }];
      at = list.length > 2 ? list[0] : list[list.length - 1];
      live = new Map(list.map((x) => {
        const from = x.from === undefined ? null : host.track(x.from), to = x.to === undefined ? null : host.track(x.to);
        return [x, () => ({ ...x, ...(from ? { from: from() } : {}), ...(to ? { to: to() } : {}) })];
      }));
      return [
        ...(off ? [] : [{ label: "Pages", row: [], make: (row             ) => face(row, m , list) }, { label: "", sep: true }]),
        { label: "Marges", icon: host.icon("margins", 14), disabled: off, sub: () => margins(m ) },
        { label: "Numéros de ligne", icon: host.icon("hash", 14), disabled: off, sub: () => lines(m ) },
        { label: "Saut de page", icon: host.icon("pageBreak", 14), key: "⌘↵", disabled: off || !sel || !inFlow(m , sel.a.idx), run: host.pageBreak },
      ];
    }
    return { items };
  }

  return { folios, scopes, pagesOf, facing, bodyEnd, mount };
}

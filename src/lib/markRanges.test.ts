import { describe, expect, it, vi } from "vitest";
import { createBlockTextIndex, createTextRangeFinder, findTextRanges } from "./markRanges";
import katex from "katex";

function root(html: string): HTMLElement {
  const el = document.createElement("div");
  el.innerHTML = html;
  document.body.append(el);
  return el;
}

describe("findTextRanges", () => {
  it("trouve un passage contenu dans un seul nœud texte", () => {
    const r = findTextRanges(root("<p>les tuiles MOD10A1 sont exportées</p>"), "tuiles MOD10A1");
    expect(r).toHaveLength(1);
    expect(r[0].toString()).toBe("tuiles MOD10A1");
  });

  it("trouve un passage qui traverse du gras", () => {
    const r = findTextRanges(root("<p>la fraction <b>glaciaire</b> dynamique</p>"), "fraction glaciaire dynamique");
    expect(r).toHaveLength(1);
    expect(r[0].toString()).toBe("fraction glaciaire dynamique");
  });

  it("trouve un passage qui traverse deux paragraphes", () => {
    const r = findTextRanges(root("<p>seuil habituel</p><p>et la base</p>"), "seuil habituel\net la base");
    expect(r).toHaveLength(1);
  });

  it("trouve chaque occurrence d'un passage répété", () => {
    const r = findTextRanges(root("<p>albédo</p><p>albédo</p>"), "albédo");
    expect(r).toHaveLength(2);
  });

  it("ne renvoie rien pour un passage absent", () => {
    expect(findTextRanges(root("<p>albédo</p>"), "glacier")).toHaveLength(0);
  });

  it("ne renvoie rien pour un passage vide", () => {
    expect(findTextRanges(root("<p>albédo</p>"), "")).toHaveLength(0);
  });
});

it("ignores annotation numbers when matching quoted text", () => {
  const host = root('<p>Version 1</p><button class="anno-badge">1</button>');
  const ranges = findTextRanges(host, "1");
  expect(ranges).toHaveLength(1);
  expect(ranges[0].endContainer.parentElement?.tagName).toBe("P");
});

it("ne place pas une note de texte brut sur la source masquée d'une formule", () => {
  const host = root(`<p>Écrire x^2</p><p>${katex.renderToString("x^2")}</p>`);
  const found = findTextRanges(host, "x^2");
  expect(found).toHaveLength(1);
  expect(found[0].startContainer).toBe(host.querySelector("p")!.firstChild);
});

it("finds saved WebKit selections crossing KaTeX without matching the hidden TeX source", () => {
  const host = root(`<p>Forcing below 0.65 W m ${katex.renderToString('^{-2}')}, although summers vary.</p>`);
  const ranges = findTextRanges(host, "Forcing below 0.65 W m \n−\n2\n−2\n , although summers vary.");
  expect(ranges).toHaveLength(1);
  expect(ranges[0].startContainer.textContent).toContain("Forcing below");
  expect(ranges[0].endContainer.textContent).toContain("although summers vary");
});

it("does not loosen ordinary word boundaries just because another paragraph contains math", () => {
  const host = root(`<p>some words here</p><p>${katex.renderToString('x')}</p>`);
  expect(findTextRanges(host, "somewords here")).toHaveLength(0);
  const withMath = root(`<p>cannot ${katex.renderToString('^{-2}')} vary</p>`);
  expect(findTextRanges(withMath, "can not − 2 −2 vary")).toHaveLength(0);
});

it("une passe aplatit le fil une seule fois pour toutes les annotations", () => {
  const host = root("<p>Glace <strong>et neige</strong></p><p>En altitude</p>");
  const walkers = vi.spyOn(document, "createTreeWalker");
  try {
    const find = createTextRangeFinder(host);
    expect(find("Glace et neige")[0].toString()).toBe("Glace et neige");
    expect(find("neige En altitude")).toHaveLength(1);
    expect(find("été")).toHaveLength(0);
    expect(walkers).toHaveBeenCalledTimes(1);
    host.firstChild!.textContent = "été";
    expect(createTextRangeFinder(host)("été")).toHaveLength(1);
    expect(walkers).toHaveBeenCalledTimes(2);
  } finally { walkers.mockRestore(); }
});

it("conserve les deux extrémités UTF-16 entre blocs, blancs multiples et surlignages", () => {
  const host = root("<p>🎓  Le mot <b>gla</b>cier\u00a0\u202fdu\t nord.</p><p>   La glace  se forme.</p>");
  const find = createTextRangeFinder(host);
  const [whole] = find("mot glacier du nord.\nLa glace");
  const p = host.querySelectorAll("p");
  expect(whole.startContainer).toBe(p[0].firstChild);
  expect(whole.startOffset).toBe("🎓  Le ".length);
  expect(whole.endContainer).toBe(p[1].firstChild);
  expect(whole.endOffset).toBe("   La glace".length);
  expect(find("glacier")[0].toString()).toBe("glacier");
  expect(find("glace se forme")[0].toString()).toBe("glace  se forme");
  expect(find("nord.La")).toHaveLength(0);
  expect(find("gla cier")).toHaveLength(0);
});

it("retrouve les passages dans un très long nœud sans décaler les occurrences", () => {
  const head = "La neige du nord. ".repeat(12_000);
  const host = root(`<p>${head}Fin\n    de la série. Fin de la série.</p>`);
  const ranges = findTextRanges(host, "Fin de la série");
  expect(ranges.map(r => r.startOffset)).toEqual([head.length, head.length + "Fin\n    de la série. ".length]);
  expect(ranges.map(r => r.toString())).toEqual(["Fin\n    de la série", "Fin de la série"]);
});

it("l'index des rangées garde les mêmes nœuds et positions après recyclage, retrait et retour", () => {
  const host = root(
    'Début<section><div class="row"><p>🎓  La <b>gla</b>ce</p><p>de mer</p></div></section>'
    + '<div class="row"><button class="anno-badge">42</button></div><div class="row"> \t </div>'
    + '<div><div class="row"><div class="row">fond</div><i>doucement.</i></div></div>'
    + `<div class="row">Seuil 0.65 W m ${katex.renderToString('^{-2}')}, puis la glace.</div>Fin`,
  );
  const index = createBlockTextIndex(host, "row");
  const queries = [
    "Début 🎓 La glace", "glace de mer fond doucement.", "42", "glace",
    "Seuil 0.65 W m \n−\n2\n−2\n , puis la glace. Fin", "glace. Fin",
    "mer gèle", "mer fond", "mer doucement.", "doucement. Seuil", "doucement. Fin",
  ];
  const compare = () => {
    const read = index.read();
    const reference = createTextRangeFinder(host);
    for (const query of queries) {
      const expected = reference(query);
      const actual = read(query);
      expect(actual, query).toHaveLength(expected.length);
      expected.forEach((range, i) => {
        expect(actual[i].startContainer).toBe(range.startContainer);
        expect(actual[i].endContainer).toBe(range.endContainer);
        expect(actual[i].startOffset).toBe(range.startOffset);
        expect(actual[i].endOffset).toBe(range.endOffset);
      });
    }
    return read;
  };
  expect(compare()(queries[4])).toHaveLength(1);
  expect(compare()("glace")).toHaveLength(2);
  const live = host.querySelector(".row .row")!.firstChild as Text;
  live.data = "gèle";
  index.invalidate(live);
  expect(compare()("mer gèle")).toHaveLength(1);
  const formula = host.querySelector(".katex")!.parentElement!;
  formula.remove();
  index.invalidate(host);
  expect(compare()("doucement. Fin")).toHaveLength(1);
  formula.textContent = "glace";
  host.prepend(formula);
  index.invalidate(host);
  expect(compare()("glace")[0].startContainer).toBe(formula.firstChild);
});

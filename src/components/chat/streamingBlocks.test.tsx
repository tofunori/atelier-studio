import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { Root } from "mdast";
import { MdBody, MD_COMPONENTS, MD_COMPONENTS_STREAMING } from "./md";
import { BASE_PLUGINS } from "./mdPlugins";
import { plainList, plainTable } from "./streamingBlocks";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
afterEach(cleanup);

const header = "| Poste | Neige | Observation |\n| :--- | ---: | :---: |\n";
const body = "|Nord| 1,4 %| regel    tardif |\n| Sud | −2,1 % |  |\n";
function view(text: string, reference = false, streaming = true) {
  // La copie des extensions emprunte le parcours complet de remark-gfm.
  return <MdBody text={text} streaming={streaming}
    components={streaming ? MD_COMPONENTS_STREAMING : MD_COMPONENTS}
    remarkPlugins={reference ? [...BASE_PLUGINS.remark] : BASE_PLUGINS.remark}
    rehypePlugins={BASE_PLUGINS.rehype} />;
}

it("produit le même HTML que GFM à chaque caractère puis à la fermeture du tableau", () => {
  expect(plainTable(header + body)).not.toBeNull();
  const stream = render(view(header)), full = render(view(header, true));
  for (let end = 1; end <= body.length; end++) {
    const part = header + body.slice(0, end);
    stream.rerender(view(part));
    full.rerender(view(part, true));
    expect(stream.container.innerHTML, part).toBe(full.container.innerHTML);
  }
  expect(stream.container.querySelectorAll("td[data-num][data-label='Neige']")).toHaveLength(2);
  for (const streaming of [true, false]) {
    const part = header + body + "\nSuite.";
    stream.rerender(view(part, false, streaming));
    full.rerender(view(part, true, streaming));
    expect(stream.container.innerHTML).toBe(full.container.innerHTML);
  }
});

it("préserve les alignements, les mots longs et les cellules vides", () => {
  for (const text of [
    "|a|b|\n|-|-|\n||b",
    "| |  2  |   3|\n|:--|---:|---|\n|A | | |",
    header + "|nord-est|0|0123456789abcdefghijklmnopqrstuvwxyz|",
    header + "||  |Valeur   double|",
  ]) {
    expect(plainTable(text), text).not.toBeNull();
    expect(render(view(text)).container.innerHTML, text).toBe(render(view(text, true)).container.innerHTML);
  }
});

it("laisse à GFM les syntaxes complexes ou ambiguës et respecte les extensions appelantes", () => {
  for (const cell of ["a\\|b", "`x`", "*a*", "a&nbsp;b", "WWW.Example.org", "a@b.fr", "$x$", "[x](p)", "<br>", "a b", "a\tb"]) {
    expect(plainTable(header + "| nord | 4 | " + cell + " |"), cell).toBeNull();
  }
  for (const text of [header + "note libre", header + "|1|2|3|4|", header + "|1|\n|2|3|4|", "|a|b|\n|:|:|\n|1|2|"]) {
    expect(plainTable(text)).toBeNull();
  }
  const seen = vi.fn(() => undefined);
  render(<MdBody text={header + body} streaming components={MD_COMPONENTS_STREAMING}
    remarkPlugins={[...BASE_PLUGINS.remark, () => seen]} rehypePlugins={BASE_PLUGINS.rehype} />);
  expect(seen).toHaveBeenCalled();
});

it("garde le même HTML à chaque caractère, y compris quand la liste devient complexe", () => {
  const first = "- **Station nord** — neige fine, 4 cm.  \n";
  const rest = "- **Sud** : 2,3 °C\n- 100 % de glace\n- [x] tâche\n  - sous-liste";
  const stream = render(view(first)), full = render(view(first, true));
  for (let end = 1; end <= rest.length; end++) {
    const part = first + rest.slice(0, end);
    stream.rerender(view(part));
    full.rerender(view(part, true));
    expect(stream.container.innerHTML, part).toBe(full.container.innerHTML);
  }
  for (const streaming of [true, false]) {
    const part = first + rest + "\n\nSuite.";
    stream.rerender(view(part, false, streaming));
    full.rerender(view(part, true, streaming));
    expect(stream.container.innerHTML).toBe(full.container.innerHTML);
  }
});

it("préserve les numéros, les libellés et les espaces des listes compactes", () => {
  for (const text of [
    "- **Nord** — 0,3 °C\n- **Sud**\n",
    "* **Tête.**: détail\n* 9,9 %\u00a0",
    "+ été\n+ 凍結\n+ neige\u202f!  ",
    "0. azur\n3. **Océan**, haut\n",
    "003) premier\n4) second\n5) 1.2",
  ]) {
    expect(plainList(text), text).not.toBeNull();
    expect(render(view(text)).container.innerHTML, text).toBe(render(view(text, true)).container.innerHTML);
  }
});

it("ne reparcourt pas les lignes déjà écrites quand une puce ou un titre est en suspens", () => {
  const parse = vi.fn((_line: string): Root => ({ type: "root", children: [{
    type: "list", ordered: false, children: [{ type: "listItem", children: [] }],
  }] }));
  const first = "- **Mesure** — 32 °C\n".repeat(80);
  for (const part of ["-", "- ", "- **Station **", "- **Station 0099****"]) {
    parse.mockClear();
    const source = first + part;
    const list = plainList(source, parse);
    expect(parse.mock.calls).toEqual([[part]]);
    expect(list).not.toBeNull();
  }
  expect(plainList("- Avant\n- **\n- Après", parse)).toBeNull();
  // Inclure les cas où la suite s'avère être une règle horizontale.
  for (const source of ["* Avant\n* **", "- Avant\n- **Station **", "1. A\n2.", "- A\n- **B****"]) {
    expect(render(view(source)).container.innerHTML).toBe(render(view(source, true)).container.innerHTML);
  }
});

it("confie les listes ambiguës, imbriquées ou enrichies au parseur courant", () => {
  for (const next of [
    "+ suite", "1) suite", "  - suite", "suite", "\n- suite", "-   suite", "- 1. suite",
    "- 3)", "- - -", "- # titre", "- x &amp; y", "- x_www", "- a@b.fr", "- WWW.a.fr",
    "- http://test.fr", "- $x$", "- [ ] choix", "- <br>", "- détail *ici*", "- **fin **",
    "- **été**reste", "- test\tfin", "- **a** [b](c)", "- am**b**", "- \u00a0",
  ]) {
    expect(plainList("- Givre\n" + next), next).toBeNull();
  }
  const seen = vi.fn(() => undefined);
  render(<MdBody text={"- A\n- B"} streaming components={MD_COMPONENTS_STREAMING}
    remarkPlugins={[...BASE_PLUGINS.remark, () => seen]} rehypePlugins={BASE_PLUGINS.rehype} />);
  expect(seen).toHaveBeenCalled();
});

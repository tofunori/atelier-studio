import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { Inline, plainText } from "./Inline";

const html = (text: string, words?: string[]) => render(<Inline text={text} words={words} />).container.innerHTML;

it("montre l'italique et les indices, jamais les autres balises", () => {
  expect(html("CO<sub>2</sub> sur <i>Picea</i> <b>gras</b>")).toBe("CO<sub>2</sub> sur <i>Picea</i> gras");
  expect(plainText("CO<sub>2</sub> <span class=\"x\">pur</span>")).toBe("CO2 pur");
});

it("n'exécute rien de ce qu'un titre contient", () => {
  expect(html("<img src=x onerror=alert(1)> et <script>non</script>")).not.toMatch(/<(img|script)/);
});

it("fait ressortir les mots cherchés, même dans l'italique", () => {
  expect(html("Glace <i>glacée</i>", ["glace"])).toBe("<b>Glace</b> <i><b>glacé</b>e</i>");
});

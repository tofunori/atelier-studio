import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import katex from "katex";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

import { MD_COMPONENTS, MD_COMPONENTS_STREAMING, MdBody, useMdPlugins } from "./md";

function Reply({ text, reference = false, streaming = true }: {
  text: string; reference?: boolean; streaming?: boolean;
}) {
  const { remark, rehype } = useMdPlugins();
  // La copie de la liste demande le parcours habituel des extensions externes.
  return <MdBody text={text} streaming={streaming} components={streaming ? MD_COMPONENTS_STREAMING : MD_COMPONENTS}
    remarkPlugins={remark} rehypePlugins={reference ? [...rehype] : rehype} />;
}

beforeAll(async () => {
  const { container, unmount } = render(<Reply text="$x$" />);
  try {
    await waitFor(() => expect(container.querySelector(".katex")).not.toBeNull(), { timeout: 4000 });
  } finally { unmount(); }
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("formules du bloc en cours de rédaction", () => {
  it("ne recalcule pas la formule pendant les cent mots suivants et conserve la sélection", () => {
    const compile = vi.spyOn(katex, "renderToString");
    const start = "Soit $\\frac{1}{2}$";
    const { container, rerender } = render(<Reply text={start} />);
    const formula = container.querySelector(".katex")!;
    const source = formula.querySelector("math annotation")!;
    expect(source.textContent).toBe("\\frac{1}{2}");
    const selection = window.getSelection()!;
    selection.selectAllChildren(source);
    for (let i = 1; i <= 100; i++) rerender(<Reply text={start + " mot".repeat(i)} />);
    expect(compile).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".katex")).toBe(formula);
    expect(selection.toString()).toBe("\\frac{1}{2}");
    expect(formula.querySelector(".sw")).toBeNull();
    expect(formula.querySelector('.katex-html[aria-hidden="true"]')).not.toBeNull();
    expect(container.querySelectorAll(".sw")).toHaveLength(40);
    rerender(<Reply text={start + " mot".repeat(100) + "\n\nAutre paragraphe."} />);
    expect(compile).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".katex")).toBe(formula);
    expect(selection.toString()).toBe("\\frac{1}{2}");
    rerender(<Reply text="Soit $x^3$ à présent" />);
    expect(compile).toHaveBeenCalledTimes(2);
    expect(container.querySelector("math annotation")?.textContent).toBe("x^3");
  });

  it("ne partage aucun rendu entre messages et respecte le mouvement réduit", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const compile = vi.spyOn(katex, "renderToString");
    const first = render(<Reply text="Valeur $x$" />);
    first.rerender(<Reply text="Valeur $x$ finale" />);
    expect(first.container.querySelector(".sw")).toBeNull();
    expect(compile).toHaveBeenCalledTimes(1);
    first.unmount();
    render(<Reply text="Autre réponse $x$" />);
    expect(compile).toHaveBeenCalledTimes(2);
  });

  it("restitue le même HTML et MathML, y compris dans les erreurs, liens, tableaux et blocs", () => {
    const message = render(<Reply text="" />);
    const reference = render(<Reply text="" reference />);
    for (const text of [
      "Une formule $x^",
      "Une formule $x^2$ puis **$\\sqrt{y}$** et `$z$`.",
      "Une formule $\\frac{1$ puis $x^2$.",
      "$$\n\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}\n$$\nLa suite.",
      "```math\nx^2\n```",
      "[Valeur $a$](https://example.org) et $b$",
      "| Date | $x^2$ |\n| --- | --- |\n| 2024 | $y$ |",
      "Formule $\\href{https://example.org}{x}$ et $\\text{<b>}$",
    ]) {
      message.rerender(<Reply text={text} />);
      reference.rerender(<Reply text={text} reference />);
      expect(message.container.innerHTML, text).toBe(reference.container.innerHTML);
      expect(message.container.querySelector("atelier-formula, .katex a, .katex b")).toBeNull();
    }
    const final = "Une formule $x^2$ puis **$\\sqrt{y}$**.";
    message.rerender(<Reply text={final} streaming={false} />);
    reference.rerender(<Reply text={final} streaming={false} reference />);
    expect(message.container.innerHTML).toBe(reference.container.innerHTML);
    expect(message.container.querySelectorAll(".katex")).toHaveLength(2);
    expect(message.container.querySelector(".sw")).toBeNull();
  });
});

// ContextShelf : les notes et les fichiers se lisent dans la marge, une ligne
// chacun (« La marge », 2026-12-25) ; les images, les collages et les
// références gardent leur pilule fine (.chip.context-pill). Couvert ici :
// ouverture, images en grand, citations groupées en popover, retrait unitaire.
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { ContextShelf, type ShelfAttachment } from "./ContextShelf";
import { setLanguage } from "../../lib/i18n";
import { onOpenPicture } from "../../lib/pictures";

vi.mock("../../lib/localImage", () => ({
  localImagePreviewUrl: vi.fn(async (path: string) => `data:lu,${path}`),
}));

afterEach(cleanup);
beforeEach(() => setLanguage("fr"));

function shelf(attachments: ShelfAttachment[], projectRoot?: string) {
  const onRemoveAttachment = vi.fn();
  const onOpenPaste = vi.fn();
  const utils = render(
    <ContextShelf attachments={attachments} projectRoot={projectRoot}
      onRemoveAttachment={onRemoveAttachment} onOpenPaste={onOpenPaste} />,
  );
  return { onRemoveAttachment, onOpenPaste, ...utils };
}

const marks = (root: Element) => [...root.querySelectorAll(".margin-draft .margin-mark")].map((mark) => mark.textContent);

describe("ContextShelf en pilules unifiées", () => {
  it("fichier joint sans note → son nom sur une ligne, clic = l'ouvrir, retrait nommé", () => {
    const { onRemoveAttachment, onOpenPaste, container } = shelf([
      { name: "plot.csv", lines: null, kind: "file", path: "/p/figs/plot.csv", text: "Fichier du projet : /p/figs/plot.csv" },
    ]);

    const line = screen.getByRole("button", { name: "Ouvrir plot.csv" });
    expect(line).toHaveTextContent(/^plot\.csv$/);
    expect(line.getAttribute("title")).toBe("/p/figs/plot.csv");
    expect(container.querySelector(".chip.context-pill")).toBeNull();

    const opened = vi.fn();
    window.addEventListener("chat-open-file", opened, { once: true });
    fireEvent.click(line);
    expect((opened.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ rel: "/p/figs/plot.csv" });
    expect(onOpenPaste).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retirer plot.csv" }));
    expect(onRemoveAttachment).toHaveBeenCalledWith(0);
  });

  it("fichier dont on n'a que le texte (vieux brouillon) → clic = aperçu", () => {
    const { onOpenPaste } = shelf([
      { name: "plot.png", lines: null, kind: "file", text: "Fichier du projet : /p/figs/plot.png" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Ouvrir plot.png" }));
    expect(onOpenPaste).toHaveBeenCalledWith({ name: "plot.png", text: "Fichier du projet : /p/figs/plot.png" });
  });

  it("texte collé → clic ouvre l'aperçu existant", () => {
    const { onOpenPaste } = shelf([
      { name: "extrait.txt", lines: null, kind: "paste", text: "contenu collé" },
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Ouvrir extrait.txt" }));
    expect(onOpenPaste).toHaveBeenCalledWith({ name: "extrait.txt", text: "contenu collé" });
  });

  it("citation avec lignes → suffixe de lignes tabulaire", () => {
    const { container } = shelf([
      { name: "will2020.pdf", lines: "12-19", kind: "quote", text: "extrait" },
    ]);
    expect(container.querySelector(".chip-lines")).toHaveTextContent("12-19");
  });

  it("images → chaque pilule ouvre la visionneuse sur toutes les images jointes, retrait nommé", () => {
    const opened = vi.fn();
    const stop = onOpenPicture(opened);
    const { onRemoveAttachment } = shelf([
      { name: "one.png", lines: null, text: "one", imageUrl: "data:image/png;base64,one" },
      { name: "notes.md", lines: null, kind: "file", text: "Fichier du projet : /p/notes.md" },
      { name: "two.png", lines: null, text: "two", imageUrl: "data:image/png;base64,two" },
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Agrandir two.png" }));
    stop();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened.mock.calls[0][0]).toMatchObject({
      start: 1,
      // Pas encore envoyée : rien à citer ni à ranger dans la galerie.
      pictures: [
        { name: "one.png", src: "data:image/png;base64,one", threadId: null },
        { name: "two.png", src: "data:image/png;base64,two", threadId: null },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Retirer two.png" }));
    expect(onRemoveAttachment).toHaveBeenCalledWith(2);
  });

  it("image collée → vignette réelle dans la pilule, nom d'horodatage remplacé", () => {
    // La dataURL est déjà en main (imageUrl) : la pilule montre l'IMAGE, pas
    // une icône générique, et « coller-1787605830634 » (horodatage brut) ne
    // sert de nom à rien — il reste dans l'infobulle.
    const { container } = shelf([
      { name: "coller-1787605830634.png", lines: null, text: "img", imageUrl: "data:image/png;base64,x" },
    ]);
    const thumb = container.querySelector(".context-pill-thumb img") as HTMLImageElement;
    expect(thumb).toBeTruthy();
    expect(thumb.getAttribute("src")).toBe("data:image/png;base64,x");
    expect(container.querySelector(".chip.context-pill")?.textContent).toContain("Image collée");
    expect(container.querySelector(".chip.context-pill")?.textContent).not.toContain("1787605830634");
    expect(container.querySelector(".chip.context-pill")?.getAttribute("title")).toBe("coller-1787605830634.png");
  });

  it("image nommée (non collée) garde son nom", () => {
    const { container } = shelf([
      { name: "figure_albedo.png", lines: null, text: "img", imageUrl: "data:image/png;base64,y" },
    ]);
    expect(container.querySelector(".chip.context-pill")?.textContent).toContain("figure_albedo");
  });

  it("brouillon relu : l'aperçu perdu se relit dans le fichier, depuis la racine du projet", async () => {
    const { container } = shelf([
      { name: "bilan.png", lines: null, text: "img", path: ".fig_thumbs/bilan.png", notes: [{ n: 1, text: "axe" }] },
      { name: "coller-1787605830634.png", lines: null, text: "img", path: "/app/pasted/coller-1787605830634.png" },
    ], "/p");
    await waitFor(() => expect(
      [...container.querySelectorAll(".context-pill-thumb img")].map((img) => img.getAttribute("src")),
    ).toEqual(["data:lu,/p/.fig_thumbs/bilan.png", "data:lu,/app/pasted/coller-1787605830634.png"]));
  });

  it("image dont il ne reste ni aperçu ni fichier : une icône, rien à agrandir", () => {
    const { container } = shelf([{ name: "bilan.png", lines: null, text: "img", notes: [{ n: 1, text: "axe" }] }]);
    expect(container.querySelector(".context-pill-thumb img")).toBeNull();
    expect(container.querySelector(".context-pill-thumb svg")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Agrandir bilan.png" })).toBeNull();
  });

  it("citations groupées → pilule avec compte, popover, retraits séparés", () => {
    const { onRemoveAttachment, container } = shelf([
      { name: "will2020.pdf", lines: "12-19", kind: "quote", text: "premier extrait" },
      { name: "will2020.pdf", lines: "40-44", kind: "quote", text: "second extrait" },
    ]);

    expect(container.querySelector(".context-pill-count")).toHaveTextContent("2");
    fireEvent.click(screen.getByRole("button", { name: "Ouvrir will2020.pdf" }));
    expect(screen.getByText("second extrait")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retirer will2020.pdf 2" }));
    expect(onRemoveAttachment).toHaveBeenCalledWith(1);
  });

  it("le retrait d'un groupe retire tous ses extraits (ordre inverse)", () => {
    const { onRemoveAttachment } = shelf([
      { name: "a.md", lines: "1-2", kind: "quote", text: "x" },
      { name: "a.md", lines: "5-6", kind: "quote", text: "y" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Retirer a.md" }));
    expect(onRemoveAttachment.mock.calls.map((c) => c[0])).toEqual([1, 0]);
  });
});

// Annotations de réponse (2026-08-22) : une SEULE pilule agrégée, dépliable.
describe("pilule d'annotations", () => {
  const marks = [
    { text: "tuiles MOD10A1", kind: "an" as const, note: "vérifie plutôt août" },
    { text: "fraction glaciaire", kind: "an" as const },
  ];

  it("agrège les annotations en une pilule comptée, dépliable et retirable", () => {
    const onRemoveAnnotation = vi.fn();
    const { container } = render(
      <ContextShelf
        attachments={[]}
        onRemoveAttachment={vi.fn()}
        onOpenPaste={vi.fn()}
        annotations={marks}
        onRemoveAnnotation={onRemoveAnnotation}
      />,
    );

    // capsule discrète (variante B, 2026-11-09) : plus une pilule à bordure
    expect(container.querySelectorAll(".chip.context-pill")).toHaveLength(0);
    const pills = container.querySelectorAll(".anno-pill");
    expect(pills).toHaveLength(1);
    expect(pills[0]).toHaveTextContent("2 annotations");

    fireEvent.click(pills[0]);
    expect(pills[0]).toHaveAttribute("data-popup-open");
    expect(screen.getByText("tuiles MOD10A1")).toBeTruthy();
    expect(screen.getByText("vérifie plutôt août")).toBeTruthy();
    expect(screen.getByText("Annotation sans commentaire")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retirer fraction glaciaire" }));
    expect(onRemoveAnnotation).toHaveBeenCalledWith("fraction glaciaire");
  });

  it("« Tout retirer » vide la liste en un geste et la referme", () => {
    const onClearAnnotations = vi.fn();
    const { container } = render(
      <ContextShelf
        attachments={[]}
        onRemoveAttachment={vi.fn()}
        onOpenPaste={vi.fn()}
        annotations={marks}
        onRemoveAnnotation={vi.fn()}
        onClearAnnotations={onClearAnnotations}
      />,
    );
    fireEvent.click(container.querySelector(".anno-pill")!);
    expect(screen.getByText("jointes au message")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Tout retirer" }));
    expect(onClearAnnotations).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("jointes au message")).toBeNull();
  });

  it("accorde le libellé au singulier", () => {
    render(
      <ContextShelf
        attachments={[]}
        onRemoveAttachment={vi.fn()}
        onOpenPaste={vi.fn()}
        annotations={[marks[0]]}
        onRemoveAnnotation={vi.fn()}
      />,
    );
    expect(screen.getByText("1 annotation")).toBeTruthy();
  });
});

it("LaTeX : deux passages sous un seul nom, chacun s'ouvre et se retire à part", () => {
  const { container, onRemoveAttachment } = shelf([
    { name: "results_en.tex", lines: "45-49", text: "Premier passage" },
    { name: "results_en.tex", lines: "82-91", text: "Second passage" },
  ]);
  expect(marks(container)).toEqual(["L45–49", "L82–91"]);
  expect(screen.getAllByText("results_en.tex")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "results_en.tex L82–91" }));
  const peek = document.querySelector(".margin-peek")!;
  expect(peek).toHaveTextContent("Second passage");
  expect(peek).toHaveTextContent("sans commentaire");
  fireEvent.click(screen.getByRole("button", { name: "Retirer results_en.tex L82–91" }));
  expect(onRemoveAttachment.mock.calls).toEqual([[1]]);
});

// Retirer une pièce jointe ne laisse aucune trace dans la boîte de prompt :
// la ligne « … retiré. Annuler » a été supprimée (Thierry 2026-09-11).
it("retirer la pièce jointe ne laisse ni mention ni bouton Annuler", () => {
  const attachment: ShelfAttachment = {name:"methods.tex", lines:null, text:"contenu", kind:"file", path:"/repo/methods.tex"};
  const onRemoveAttachment = vi.fn();
  const {container, rerender} = render(<ContextShelf attachments={[attachment]} onOpenPaste={vi.fn()} onRemoveAttachment={onRemoveAttachment} />);
  fireEvent.click(screen.getByRole("button", {name:"Retirer methods.tex"}));
  expect(onRemoveAttachment).toHaveBeenCalledWith(0);
  rerender(<ContextShelf attachments={[]} onOpenPaste={vi.fn()} onRemoveAttachment={onRemoveAttachment} />);
  expect(container).toBeEmptyDOMElement();
});

it("le contexte vivant n'occupe plus la rangée : rien à montrer, rien de rendu", () => {
  const { container } = shelf([]);
  expect(container.querySelector(".context-pills")).toBeNull();
});

it("notes prises dans Word → le document une fois, une ligne par note, le passage entier au clic", () => {
  const doc = "/Documents/Thèse/Chapitre1 revCK.docx";
  const { onRemoveAttachment, container } = shelf([
    { name: "Chapitre1 revCK.docx", lines: null, kind: "file", path: doc, text: `${doc} (p12) : « 0.0021/summer »\nCommentaire : Par été ou par an ?` },
    { name: "Collage 1", lines: "3", kind: "paste", text: "a\nb\nc" },
    { name: "Chapitre1 revCK.docx", lines: null, kind: "file", path: doc, text: `${doc} (p16) : « 72% of the total darkening »\nCommentaire : (voir passage)` },
  ]);
  expect(container.querySelectorAll(".margin-group")).toHaveLength(1);
  // La note d'abord, son passage ensuite ; sans note, le passage seul.
  expect([...container.querySelectorAll(".margin-draft")].map((row) => row.textContent)).toEqual([
    "¶ 12Par été ou par an ?0.0021/summer…",
    "¶ 1672% of the total darkening…",
  ]);
  expect(container.querySelectorAll(".chip.context-pill")).toHaveLength(1);
  expect(container.querySelector(".margin-sheet svg:not(.margin-remove svg)")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Chapitre1 revCK.docx ¶ 12" }));
  expect(document.querySelector(".margin-peek .margin-passage")).toHaveTextContent("0.0021/summer");
  expect(document.querySelector(".margin-peek .margin-comment")).toHaveTextContent("Par été ou par an ?");
  fireEvent.click(screen.getByRole("button", { name: "Retirer Chapitre1 revCK.docx ¶ 16" }));
  expect(onRemoveAttachment).toHaveBeenLastCalledWith(2);
  onRemoveAttachment.mockClear();
  // Le ✕ du document emporte toutes ses notes, de la dernière à la première.
  fireEvent.click(screen.getByRole("button", { name: "Retirer Chapitre1 revCK.docx" }));
  expect(onRemoveAttachment.mock.calls).toEqual([[2], [0]]);
});

it("au-delà de quatre notes, trois se montrent et le reste attend", () => {
  const doc = "/p/revCK.docx";
  const { container } = shelf(Array.from({ length: 6 }, (_, i) => (
    { name: "revCK.docx", lines: null, kind: "file" as const, path: doc, text: `${doc} (p${i + 1}) : « passage ${i} »\nCommentaire : note ${i}` })));
  expect(marks(container)).toEqual(["¶ 1", "¶ 2", "¶ 3"]);
  fireEvent.click(screen.getByRole("button", { name: "3 autres notes" }));
  expect(marks(container)).toHaveLength(6);
});

it("passage pris dans une bulle Word → la ligne dit de qui elle vient", () => {
  const doc = "/Documents/GEO1063/TP6.docx";
  const { container } = shelf([
    { name: "TP6.docx", lines: null, kind: "file", path: doc, text: `${doc} (p12, bulle de Thierry) : « le schéma est celui de l'exemple »\nCommentaire : Compare avec l'énoncé` },
  ]);
  expect(container.querySelector(".margin-draft")).toHaveTextContent("¶ 12Compare avec l'énoncéBulle de Thierry…le schéma est celui de l'exemple…");
});

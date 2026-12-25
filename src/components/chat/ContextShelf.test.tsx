// ContextShelf : ce qui va partir avec le message, une tuile par pièce
// (2026-12-25). Couvert ici : ce que dit chaque tuile, la fiche d'une note et sa
// retouche, les images en grand, la rangée unique et « + n », les retraits.
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { ContextShelf, type ShelfAttachment } from "./ContextShelf";
import { receiveFileCards, resetFileCards } from "../../lib/chatFileCards";
import { retouched } from "../../lib/draftTiles";
import { setLanguage } from "../../lib/i18n";
import { onOpenPicture } from "../../lib/pictures";

vi.mock("../../lib/localImage", () => ({
  localImagePreviewUrl: vi.fn(async (path: string) => `data:lu,${path}`),
}));

afterEach(() => { cleanup(); vi.restoreAllMocks(); resetFileCards(); });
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

/** Les deux lignes de chaque tuile. */
const tiles = (root: Element) => [...root.querySelectorAll(".tile-words")].map((words) =>
  [".tile-top", ".tile-sub"].map((line) => words.querySelector(line)?.textContent ?? ""));
const button = (name: string) => screen.getByRole("button", { name });

describe("une tuile par pièce", () => {
  it("deux annotations d'un PDF sur les mêmes mots restent deux tuiles", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const text = "/p/sources/Aubry.pdf (p. 4) : « la neige fond »\nCommentaire : à citer";
    const pinned = (id: string) => ({ name: "Aubry.pdf", lines: "4", text, pdfAnnotation: { origin: "pdf", rel: "sources/Aubry.pdf", id } });
    const { container } = shelf([pinned("a"), pinned("b")]);
    expect(tiles(container)).toHaveLength(2);
    expect(errors).not.toHaveBeenCalled();
  });

  it("fichier joint sans note → son nom et ce qu'il est, clic = l'ouvrir, retrait nommé", () => {
    receiveFileCards([{ path: "/p/figs/plot.csv", size: 24_000 }]);
    const { onRemoveAttachment, onOpenPaste, container } = shelf([
      { name: "plot.csv", lines: null, kind: "file", path: "/p/figs/plot.csv", text: "Fichier du projet : /p/figs/plot.csv" },
    ]);

    const line = screen.getByRole("button", { name: "Ouvrir plot.csv" });
    expect(tiles(container)).toEqual([["plot.csv", "CSV · 24 Ko"]]);
    expect(line.closest("[title]")!.getAttribute("title")).toBe("/p/figs/plot.csv");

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

  it("dit de chaque pièce ce qu'elle est", () => {
    const { container } = shelf([
      { name: "will2020.pdf", lines: "12-19", kind: "quote", text: "extrait" },
      { name: "Collage 1", lines: "3", kind: "paste", text: "a\nb\nc" },
      { name: "figs/", lines: "12 files, +3", kind: "folder", text: "dossier" },
      { name: "nature.com", lines: null, kind: "link", text: "https://nature.com" },
      { name: "/p/perdu.pdf", lines: null, kind: "file", text: "Fichier : /p/perdu.pdf", origin: "Finder" },
    ]);
    expect(tiles(container)).toEqual([
      ["will2020", "12–19"], ["Collage 1", "3 lignes"], ["figs/", "12 fichiers"], ["nature.com", "Lien"], ["/p/perdu.pdf", "PDF · Finder"],
    ]);
  });

  it("images → chaque vignette ouvre la visionneuse sur toutes les images jointes, retrait nommé", () => {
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

  it("image collée → sa vignette suffit, son nom se lit au survol", () => {
    const { container } = shelf([
      { name: "coller-1787605830634.png", lines: null, text: "img", imageUrl: "data:image/png;base64,x" },
    ]);
    expect(container.querySelector(".tile-thumb img")!.getAttribute("src")).toBe("data:image/png;base64,x");
    expect(container.querySelector(".tile")!.getAttribute("title")).toBe("coller-1787605830634.png");
    // L'horodatage ne se lit nulle part, pas même par un lecteur d'écran.
    expect(container.querySelector(".context-tiles")!.textContent).toBe("");
    expect(button("Agrandir Image collée")).toBeTruthy();
  });

  it("figure annotée → la vignette, puis la première note", () => {
    const { container } = shelf([{ name: "bilan.png", lines: null, text: "img", imageUrl: "data:image/png;base64,y",
      notes: [{ n: 1, text: "axe trop court" }, { n: 2, text: "couleur" }] }]);
    expect(tiles(container)).toEqual([["axe trop court", "2 notes · bilan.png"]]);
  });

  it("fichier d'image joint → sa vignette ; illisible, il garde son nom", async () => {
    const { container } = shelf([
      { name: "fig3.png", lines: null, kind: "file", path: "/p/fig3.png", text: "Fichier du projet : /p/fig3.png" },
      { name: "vieux.png", lines: null, kind: "file", text: "Fichier du projet : /p/vieux.png" },
    ]);
    await waitFor(() => expect(container.querySelector(".tile-thumb img")!.getAttribute("src")).toBe("data:lu,/p/fig3.png"));
    expect(tiles(container)).toEqual([["vieux.png", "PNG"]]);
  });

  it("brouillon relu : l'aperçu perdu se relit dans le fichier, depuis la racine du projet", async () => {
    const { container } = shelf([
      { name: "bilan.png", lines: null, text: "img", path: ".fig_thumbs/bilan.png", notes: [{ n: 1, text: "axe" }] },
      { name: "coller-1787605830634.png", lines: null, text: "img", path: "/app/pasted/coller-1787605830634.png" },
    ], "/p");
    await waitFor(() => expect(
      [...container.querySelectorAll(".tile-thumb img")].map((img) => img.getAttribute("src")),
    ).toEqual(["data:lu,/p/.fig_thumbs/bilan.png", "data:lu,/app/pasted/coller-1787605830634.png"]));
  });

  it("image dont il ne reste ni aperçu ni fichier : une icône, rien à agrandir", () => {
    const { container } = shelf([{ name: "bilan.png", lines: null, text: "img", notes: [{ n: 1, text: "axe" }] }]);
    expect(container.querySelector(".tile-thumb img")).toBeNull();
    expect(container.querySelector(".tile-thumb svg")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Agrandir bilan.png" })).toBeNull();
  });

  it("extraits d'une même source → une tuile, sa liste, retraits séparés", () => {
    const { onRemoveAttachment, container } = shelf([
      { name: "will2020.pdf", lines: "12-19", kind: "quote", text: "premier extrait" },
      { name: "will2020.pdf", lines: "40-44", kind: "quote", text: "second extrait" },
    ]);

    expect(tiles(container)).toEqual([["will2020", "2 extraits"]]);
    fireEvent.click(button("will2020.pdf"));
    expect(screen.getByText("second extrait")).toBeInTheDocument();
    fireEvent.click(button("Retirer will2020.pdf 2"));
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

const DOC = "/Documents/Thèse/Chapitre1 revCK.docx";
const wordNote = (place: string, quote: string, note = "(voir passage)"): ShelfAttachment => ({
  name: "Chapitre1 revCK.docx", lines: null, kind: "file", path: DOC, text: `${DOC} (${place}) : « ${quote} »\nCommentaire : ${note}`,
});

describe("une note", () => {
  it("ses mots, puis l'endroit et le passage ; sans mot, le passage d'abord", () => {
    const { container, onRemoveAttachment } = shelf([
      wordNote("p12", "0.0021/summer", "Par été ou par an ?"),
      { name: "Collage 1", lines: "3", kind: "paste", text: "a\nb\nc" },
      wordNote("p16", "72% of the total darkening"),
      wordNote("p18, bulle de Thierry", "le schéma est celui de l'exemple", "Compare"),
    ]);
    expect(tiles(container)).toEqual([
      ["Par été ou par an ?", "¶ 120.0021/summer…"],
      ["Collage 1", "3 lignes"],
      ["72% of the total darkening…", "¶ 16sans commentaire"],
      ["Compare", "¶ 18…le schéma est celui de l'exemple…"],
    ]);
    // Aucune icône, sauf les croix.
    expect(container.querySelector("svg:not(.tile-remove svg)")).toBeNull();
    fireEvent.click(button("Retirer Chapitre1 revCK.docx ¶ 16"));
    expect(onRemoveAttachment.mock.calls).toEqual([[2]]);
  });

  it("au clic, le passage entier et d'où il vient, à ouvrir", () => {
    shelf([wordNote("p18, bulle de Thierry", "le schéma est celui\nde l'exemple", "Compare"), { name: "results_en.tex", lines: "82-91", path: "/p/results_en.tex", text: "Second passage" }]);
    fireEvent.click(button("Chapitre1 revCK.docx Bulle de Thierry ¶ 18"));
    expect(document.querySelector(".note-where")).toHaveTextContent("¶ 18Chapitre1 revCK.docxBulle de Thierry");
    expect(document.querySelector(".note-passage")!.textContent).toBe("…le schéma est celui\nde l'exemple…");
    fireEvent.click(button("results_en.tex L82–91"));
    // Un extrait sans enveloppe n'a pas de place où garder une note.
    const card = [...document.querySelectorAll(".note-card")].find((el) => el.textContent!.includes("Second passage"))!;
    expect(card).toHaveTextContent("sans commentaire");
    expect(card.querySelector("textarea")).toBeNull();
    const opened = vi.fn();
    window.addEventListener("chat-open-file", opened, { once: true });
    fireEvent.click(card.querySelector(".note-where")!);
    expect((opened.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ rel: "/p/results_en.tex", line: "82-91" });
  });

  it("se retouche avant d'envoyer ; Entrée referme et rend le champ du message", async () => {
    const texts: string[] = [];
    function Box() {
      const [drafts, setDrafts] = useState([wordNote("p12", "0.0021/summer", "Par été ou par an ?")]);
      texts.splice(0, texts.length, ...drafts.map((draft) => draft.text));
      const [field, setField] = useState<HTMLTextAreaElement | null>(null);
      return <>
        <ContextShelf attachments={drafts} onRemoveAttachment={vi.fn()} onOpenPaste={vi.fn()} fieldRef={{ current: field }}
          onEditNote={(index, note) => setDrafts((all) => all.map((entry, i) => (i === index ? retouched(entry, note) : entry)))} />
        <textarea ref={setField} aria-label="message" />
      </>;
    }
    const { container } = render(<Box />);
    fireEvent.click(button("Chapitre1 revCK.docx ¶ 12"));
    const field = await screen.findByRole("textbox", { name: "Ajouter une note" });
    await waitFor(() => expect(field).toHaveFocus());
    fireEvent.change(field, { target: { value: "Par été, " } });
    // L'espace qu'on vient de taper reste dans le champ.
    expect(field).toHaveValue("Par été, ");
    fireEvent.change(field, { target: { value: "Par été, dis-le" } });
    expect(texts).toEqual([`${DOC} (p12) : « 0.0021/summer »\nCommentaire : Par été, dis-le`]);
    expect(tiles(container)[0][0]).toBe("Par été, dis-le");
    // Majuscule Entrée va à la ligne ; Entrée finit.
    fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
    expect(document.querySelector(".note-card")).toBeTruthy();
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(document.querySelector(".note-card")).toBeNull());
    await waitFor(() => expect(screen.getByRole("textbox", { name: "message" })).toHaveFocus());
  });
});

// Annotations posées sur une réponse du chat : la même tuile (2026-12-25).
describe("annotations d'une réponse", () => {
  const marks = [
    { text: "tuiles MOD10A1", kind: "an" as const, note: "vérifie plutôt août" },
    { text: "fraction glaciaire", kind: "an" as const },
    // Un surlignage de couleur ne part pas avec le message.
    { text: "surligné", kind: "an" as const, color: "yellow" },
  ];
  const props = () => ({ onRemoveAttachment: vi.fn(), onOpenPaste: vi.fn(), onRemoveAnnotation: vi.fn(), onEditAnnotation: vi.fn(), onClearAnnotations: vi.fn() });

  it("chacune sa tuile, avant les pièces jointes ; la note se retouche et se retire", async () => {
    const calls = props();
    const { container } = render(<ContextShelf attachments={[wordNote("p12", "0.0021/summer")]} annotations={marks} {...calls} />);
    expect(tiles(container)).toEqual([
      ["vérifie plutôt août", "…tuiles MOD10A1…"], ["…fraction glaciaire…", "sans commentaire"], ["0.0021/summer…", "¶ 12sans commentaire"],
    ]);
    fireEvent.click(button("fraction glaciaire"));
    fireEvent.change(await screen.findByRole("textbox", { name: "Ajouter une note" }), { target: { value: "laquelle ?" } });
    expect(calls.onEditAnnotation).toHaveBeenCalledWith("fraction glaciaire", "laquelle ?");
    fireEvent.click(button("Retirer fraction glaciaire"));
    expect(calls.onRemoveAnnotation).toHaveBeenCalledWith("fraction glaciaire");
  });

  it("rien que des surlignages de couleur : rien à montrer", () => {
    const { container } = render(<ContextShelf attachments={[]} annotations={marks.slice(2)} {...props()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("une seule rangée", () => {
  /** Chaque tuile veut 200 px. */
  function lay(room: number) {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(room);
  }
  const shown = (root: Element) => root.querySelectorAll(".tile-slot:not(.is-rest)").length;
  const notes = Array.from({ length: 6 }, (_, i) => wordNote(`p${i + 1}`, `passage ${i}`, `note ${i}`));

  it("ce qui dépasse attend sous « + n », où chaque note se lit et se retire", () => {
    lay(700);
    const { container, onRemoveAttachment } = shelf(notes);
    expect(shown(container)).toBe(4);
    expect(button("2 autres pièces jointes")).toHaveTextContent("+ 2");
    fireEvent.click(button("2 autres pièces jointes"));
    const list = document.querySelector(".rest-list")!;
    // Le document n'est nommé qu'à la première de ses notes.
    expect([...list.querySelectorAll(".note-where")].map((el) => el.textContent)).toEqual(["¶ 5Chapitre1 revCK.docx", "¶ 6"]);
    fireEvent.click([...list.querySelectorAll<HTMLElement>(".rest-remove")][1]);
    expect(onRemoveAttachment.mock.calls).toEqual([[5]]);
  });

  it("« Tout retirer » vide la boîte et referme la liste", async () => {
    lay(300);
    const onClearAnnotations = vi.fn();
    const onRemoveAttachment = vi.fn();
    render(<ContextShelf attachments={notes.slice(0, 2)} annotations={[{ text: "tuiles", kind: "an", note: "x" }]}
      onRemoveAttachment={onRemoveAttachment} onOpenPaste={vi.fn()} onClearAnnotations={onClearAnnotations} />);
    fireEvent.click(button("2 autres pièces jointes"));
    fireEvent.click(button("Tout retirer"));
    expect(onClearAnnotations).toHaveBeenCalledTimes(1);
    expect(onRemoveAttachment.mock.calls).toEqual([[1], [0]]);
    await waitFor(() => expect(document.querySelector(".rest-list")).toBeNull());
  });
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
  expect(container).toBeEmptyDOMElement();
});

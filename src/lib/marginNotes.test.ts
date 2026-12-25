import { describe, expect, it } from "vitest";
import { draftDocuments, marginWidth, nameParts, sentDocuments } from "./marginNotes";
import { annotationCards } from "./annotationCards";
import type { DraftAttachment } from "./chatDraftStore";

const DOC = "/Documents/Thèse/revCK.docx";
const note = (place: string, quote = "passage", comment = "note") => `${DOC} (${place}) : « ${quote} »\nCommentaire : ${comment}`;
const passages = (...texts: string[]) => annotationCards(texts.join("\n\n")).cards;

describe("noms et marge", () => {
  it("un nom long se coupe au milieu et garde sa fin", () => {
    expect(nameParts("fig3_albedo.png")).toEqual(["fig3_albedo.png", ""]);
    const [start, end] = nameParts("Projet_de_these_ENV9301_2026-12-23.docx");
    expect(start + end).toBe("Projet_de_these_ENV9301_2026-12-23.docx");
    expect(end).toBe("_2026-12-23.docx");
    // Un titre d'article n'a pas d'extension à garder.
    expect(nameParts("Wildfire smoke darkens glacier ice")[1]).toBe("");
  });
  it("la marge suit le plus long repère, et disparaît sans repère", () => {
    expect(marginWidth(["¶ 12", "¶ 311–312"])).toBe(8.5);
    expect(marginWidth(["", ""])).toBe(0);
    expect(marginWidth([])).toBe(0);
  });
});

describe("documents d'un message envoyé", () => {
  it("regroupe les passages par document, même entrecoupés", () => {
    const { documents } = sentDocuments(passages(note("p12"), "/p/a.pdf (p.4) : « x »\nCommentaire : y", note("p16")), []);
    expect(documents.map((doc) => [doc.name, doc.notes.map((card) => card.location)])).toEqual([["revCK.docx", ["¶ 12", "¶ 16"]], ["a.pdf", ["p. 4"]]]);
  });
  it("deux fichiers de même nom dans deux dossiers restent deux documents", () => {
    const { documents } = sentDocuments(passages("/a/notes.md (L1) : « x »\nCommentaire : y", "/b/notes.md (L1) : « x »\nCommentaire : y"), []);
    expect(documents.map((doc) => doc.path)).toEqual(["/a/notes.md", "/b/notes.md"]);
  });
  it("un fichier annoté n'est pas répété parmi les fichiers", () => {
    const { documents } = sentDocuments(passages(note("p12")), [{ name: "revCK.docx", path: DOC, kind: "file" }, "data.csv"]);
    expect(documents.map((doc) => doc.name)).toEqual(["revCK.docx", "data.csv"]);
  });
  it("les endroits d'un même fichier se suivent dans la marge", () => {
    const { documents } = sentDocuments([], ["results.tex (lines 45-49)", "results.tex (lines 82-91)", "a.pdf (lines 4)"]);
    expect(documents.map((doc) => [doc.name, doc.mark])).toEqual([["results.tex", "L45–49, 82–91"], ["a.pdf", "p. 4"]]);
  });
  it("ce qu'on regardait va dans la marge du fichier joint ; ailleurs, la trace reste", () => {
    const file = { name: "revCK.docx", path: DOC, kind: "file" as const };
    const live = { path: DOC, name: "revCK.docx", paragraph: 308 };
    expect(sentDocuments([], [file], live)).toMatchObject({ traced: true, documents: [{ mark: "¶ 308" }] });
    expect(sentDocuments([], [file], { ...live, path: "/p/autre.docx" })).toMatchObject({ traced: false, documents: [{ mark: "" }] });
    // Une note dit déjà où : la marge du nom reste vide.
    expect(sentDocuments(passages(note("p12")), [], live)).toMatchObject({ traced: true, documents: [{ mark: "" }] });
  });
});

describe("documents de la boîte d'écriture", () => {
  const file = (name: string, more: Partial<DraftAttachment> = {}): DraftAttachment => ({ name, lines: null, kind: "file", path: `/p/${name}`, text: `Fichier : /p/${name}`, ...more });
  it("range les notes et les fichiers, laisse le reste en pastilles", () => {
    const { documents, taken } = draftDocuments([
      file("revCK.docx", { path: DOC, text: note("p12") }),
      { name: "Collage 1", lines: "3", kind: "paste", text: "a\nb\nc" },
      file("fig3.png"),
      { name: "coller.png", lines: null, text: "img", imageUrl: "data:image/png;base64,x" },
      file("revCK.docx", { path: DOC, text: note("p16") }),
    ]);
    expect(documents).toMatchObject([
      { name: "revCK.docx", files: [], notes: [{ index: 0 }, { index: 4 }] },
      { name: "fig3.png", files: [2], notes: [] },
    ]);
    expect([...taken]).toEqual([0, 2, 4]);
  });
  it("un passage joint sans un mot est un passage, pas un fichier", () => {
    const { documents } = draftDocuments([file("a.pdf", { text: "/p/a.pdf (p.4) : « ses grains grossissent »", lines: "4", kind: "quote" })]);
    expect(documents[0].notes[0].card).toMatchObject({ location: "p. 4", quote: "ses grains grossissent", comment: "" });
  });
  it("un passage de .tex porte ses lignes", () => {
    const { documents } = draftDocuments([{ name: "results.tex", lines: "82-91", text: "Second passage" }]);
    expect(documents[0].notes[0].card).toMatchObject({ location: "L82–91", quote: "Second passage", comment: "" });
  });
});

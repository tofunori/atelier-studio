import { describe, expect, it } from "vitest";
import { atelierDocumentUrl, planDocumentTab, type AtelierTab } from "./atelierDocumentTabs";

const input = {
  server: "http://127.0.0.1:19090/index.html",
  location: { kind: "project", root: "/p" } as const,
  file: "notes/été 2026.tex", nonce: "unique", options: {},
};
const linked = { kind: "associated", root: "/autre" } as const;
const hash = "f".repeat(64);

describe("ouverture de fichier dans l'atelier", () => {
  it.each([input.location, linked])("serveur et paramètres d'un document du dossier $root", (location) => {
    const target = new URL(atelierDocumentUrl({ ...input, location, line: "23:4", options: { diff: true, baseSha: hash } }));
    expect(target.origin).toBe("http://127.0.0.1:19090");
    expect(target.pathname).toBe("/.fig_thumbs/latex_studio.html");
    expect(Object.fromEntries(target.searchParams)).toEqual({
      path: `${location.root}/notes/été 2026.tex`, line: "23:4", diff: "1", base: hash,
    });
    expect(target.hash).toBe("#atelier_nonce=unique");
    const pdf = new URL(atelierDocumentUrl({ ...input, location, file: "été.pdf", options: { page: 23 } }));
    expect(pdf.pathname).toBe("/.fig_thumbs/pdf_viewer.html");
    expect(Object.fromEntries(pdf.searchParams)).toEqual({ file: "été.pdf", page: "23" });
    const passage = new URL(atelierDocumentUrl({ ...input, location, file: "été.pdf", options: { annot: "17-3 é" } }));
    expect(Object.fromEntries(passage.searchParams)).toEqual({ file: "été.pdf", annot: "17-3 é" });
    expect(new URL(atelierDocumentUrl({ ...input, location, options: { annot: "17-3" } })).searchParams.has("annot")).toBe(false);
    const word = new URL(atelierDocumentUrl({ ...input, location, file: "été.docx", line: "p13" }));
    expect(word.pathname).toBe("/.fig_thumbs/docx_studio.html");
    expect(word.searchParams.get("line")).toBe("p13");
  });

  it("sépare le jeton hors projet, le chemin, la ligne et les paramètres de diff", () => {
    const target = new URL(atelierDocumentUrl({
      ...input, location: { kind: "outside", token: "secret" },
      file: "/autre/notes?#.md", line: "1", options: { diff: true, baseSha: "invalide" },
    }));
    expect(target.pathname).toBe("/.fig_thumbs/code_editor.html");
    expect(Object.fromEntries(target.searchParams)).toEqual({ path: "/autre/notes?#.md", line: "1", diff: "1" });
    expect(target.hash).toBe("#atelier_nonce=unique&atelier_token=secret");
    const pdf = new URL(atelierDocumentUrl({ ...input, file: "a.pdf", options: { page: 100_001 } }));
    expect(pdf.searchParams.has("page")).toBe(false);
  });

  it.each([
    ["a.html", {}, "/a.html"],
    ["a.html", { source: true }, "/.fig_thumbs/latex_studio.html"],
    ["a.md", {}, "/.fig_thumbs/md_studio.html"],
    ["a.ipynb", {}, "/.fig_thumbs/ipynb_studio.html"],
    ["a.ipynb", { source: true }, "/.fig_thumbs/code_editor.html"],
    ["a.svg", {}, "/.fig_thumbs/svg_viewer.html"],
    ["a.png", { raw: true }, "/a.png"],
  ] as const)("choisit le bon rendu pour %s avec %j", (file, options, pathname) => {
    expect(new URL(atelierDocumentUrl({ ...input, file, options })).pathname).toBe(pathname);
  });
});

describe("transition d'onglet de document", () => {
  const doc = { url: atelierDocumentUrl(input), title: input.file, projectRoot: "/p" };

  it("deux clics avant le rendu désignent un seul onglet et conservent la dernière ligne", () => {
    const first = planDocumentTab([], { ...doc, pinned: true });
    const later = { ...doc, url: atelierDocumentUrl({ ...input, line: "12" }) };
    const second = planDocumentTab([], later);
    expect(first.id).toBe(second.id);
    const tabs = second.apply(first.apply([]));
    expect(tabs).toEqual([{ ...later, pinned: true, id: first.id }]);
    const again = planDocumentTab(tabs, later);
    expect(again.sameUrl).toBe(true);
    expect(again.apply(tabs)).toBe(tabs);
  });

  it("un terminal et le même fichier déjà ouvert dans un autre projet ne détournent pas le focus", () => {
    const terminal: AtelierTab = { id: "terminal", kind: "term", title: "Terminal", url: "" };
    const foreign = planDocumentTab([], { ...doc, projectRoot: "/autre" }, true);
    const tabs = foreign.apply([terminal]);
    const local = planDocumentTab(tabs, doc);
    expect(local.id).not.toBe(foreign.id);
    expect(local.apply(tabs)).toEqual([...tabs, { ...doc, id: local.id }]);
  });
});

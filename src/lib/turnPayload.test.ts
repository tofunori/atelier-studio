import { describe, expect, it } from "vitest";
import {
  archivedUserEvent,
  messageSubject,
  parseGoalCommand,
  promptWithAttachments,
  providerTurnOptions,
  structuredTurnInputs,
  supportsStructuredInputs,
  userBubbleAttachmentFields,
} from "./turnPayload";
import type { DraftAttachment } from "./chatDraftStore";

const file: DraftAttachment = { name: "plot.py", lines: "3-9", text: "/p/plot.py (p.L3-9) : « … »" };
const paste: DraftAttachment = { name: "Collage", lines: null, kind: "paste", text: "a\nb\nc" };
const figure: DraftAttachment = {
  name: "albedo.png", lines: null, text: "/p/albedo.png", imageUrl: "blob:fig",
  notes: [{ n: 1, text: "pic" }] as DraftAttachment["notes"],
};
const snapshot: DraftAttachment = { name: "capture.png", lines: null, text: "/tmp/c.png", path: "/tmp/c.png", imageUrl: "blob:snap" };

describe("promptWithAttachments", () => {
  it("préfixe les pièces jointes au prompt", () => {
    expect(promptWithAttachments("Question", [])).toBe("Question");
    expect(promptWithAttachments("Question", [file, paste])).toBe(`${file.text}\n\n${paste.text}\n\nQuestion`);
    expect(promptWithAttachments("", [file])).toBe(file.text);
  });
});

describe("userBubbleAttachmentFields", () => {
  it("nomme les fichiers avec leurs lignes et garde les collages à part", () => {
    expect(userBubbleAttachmentFields([file, paste], "/p")).toEqual({
      label: "plot.py (lines 3-9)",
      files: [{ name: "plot.py", lines: "3-9" }],
      pastes: [{ name: "Collage", text: "a\nb\nc" }],
    });
  });

  it("garde le chemin d'un fichier joint et la notice d'une référence Zotero pour leurs cartes", () => {
    const pdf: DraftAttachment = { name: "s41561.pdf", lines: null, path: "/u/Downloads/s41561.pdf", kind: "file", text: "Fichier joint : /u/Downloads/s41561.pdf" };
    const zotero: DraftAttachment = {
      name: "@smith2024", lines: "2024", kind: "zotero", text: "<zotero-reference/>",
      preview: { title: "Glacier darkening", rows: [{ label: "Year", value: "2024" }, { label: "Journal", value: "The Cryosphere" }] },
    };
    expect(userBubbleAttachmentFields([pdf, zotero], "/p")).toEqual({
      label: "s41561.pdf · @smith2024 (lines 2024)",
      files: [
        { name: "s41561.pdf", path: "/u/Downloads/s41561.pdf", kind: "file" },
        { name: "@smith2024", kind: "zotero", title: "Glacier darkening", journal: "The Cryosphere", year: "2024" },
      ],
    });
  });

  it("garde toutes les images, à part des fichiers, avec leur chemin complet et leurs notes", () => {
    const relative: DraftAttachment = { name: "carte.png", lines: null, text: "figures/carte.png", path: "figures/carte.png", imageUrl: "blob:carte" };
    expect(userBubbleAttachmentFields([figure, file, snapshot, relative], "/p")).toEqual({
      images: [
        { name: "albedo.png", src: "blob:fig", notes: figure.notes },
        { name: "capture.png", path: "/tmp/c.png", src: "blob:snap" },
        { name: "carte.png", path: "/p/figures/carte.png", src: "blob:carte" },
      ],
      label: "plot.py (lines 3-9)",
      files: [{ name: "plot.py", lines: "3-9" }],
    });
  });

  it("montre en image un collage dont l'aperçu est perdu, mais en carte une image prise avec « Joindre un fichier »", () => {
    const pasted: DraftAttachment = { name: "coller-1787605830634.png", lines: null, text: "…", path: "/app/coller-1787605830634.png" };
    const joined: DraftAttachment = { name: "carte.png", lines: null, text: "…", path: "/p/carte.png", kind: "file" };
    expect(userBubbleAttachmentFields([pasted, joined], "/p")).toEqual({
      images: [{ name: "coller-1787605830634.png", path: "/app/coller-1787605830634.png" }],
      label: "carte.png",
      files: [{ name: "carte.png", path: "/p/carte.png", kind: "file" }],
    });
  });
});

describe("messageSubject", () => {
  it("nomme un message sans un mot par ce que la personne y a mis", () => {
    const pasted: DraftAttachment = { name: "coller-1787605830634.png", lines: null, text: "…", path: "/app/coller-1787605830634.png" };
    const zotero: DraftAttachment = { name: "@smith2024", lines: "2024", kind: "zotero", text: "<zotero-reference/>", preview: { title: "Glacier darkening", rows: [] } };
    const passage: DraftAttachment = {
      name: "ch1.tex", lines: "12", kind: "file", pdfAnnotation: { origin: "", rel: "ch1.tex", id: "1" }, path: "/p/ch1.tex",
      text: "/p/ch1.tex (L12) : « Le seuil vaut 0,6 »\nCommentaire : Pourquoi 0,6 ?",
    };
    expect(messageSubject([figure])).toBe("pic");
    expect(messageSubject([passage])).toBe("Pourquoi 0,6 ?");
    expect(messageSubject([paste, zotero, file])).toBe("a, Glacier darkening, plot.py");
    expect(messageSubject([pasted, pasted, snapshot])).toBe("Pasted image, capture.png");
  });
});

describe("archivedUserEvent", () => {
  it("archive le texte, les collages avec leur nombre de lignes et les images sans leur aperçu", () => {
    const images = [{ name: "c.png", path: "/tmp/c.png", src: "data:image/png;base64,xyz", notes: figure.notes }];
    expect(archivedUserEvent({ text: "Q", ts: 5, label: "plot.py", images, pastes: [{ name: "Collage", text: "a\nb\nc" }] }, ["/tmp/c.png"])).toEqual({
      kind: "user", text: "Q", ts: 5, label: "plot.py",
      pastes: [{ name: "Collage", lines: 3, text: "a\nb\nc" }],
      images: [{ name: "c.png", path: "/tmp/c.png", notes: figure.notes }],
      imagePaths: ["/tmp/c.png"],
    });
    expect(archivedUserEvent({ text: "Q", ts: 5 }, [])).toEqual({ kind: "user", text: "Q", ts: 5 });
    expect(archivedUserEvent({ text: "", ts: 5, label: "a.pdf", files: [{ name: "a.pdf", path: "/p/a.pdf" }] }, []))
      .toEqual({ kind: "user", text: "", ts: 5, label: "a.pdf", files: [{ name: "a.pdf", path: "/p/a.pdf" }] });
  });
});

describe("entrées structurées", () => {
  it("dépendent de la capability, Codex par défaut", () => {
    expect(supportsStructuredInputs(undefined, "codex")).toBe(true);
    expect(supportsStructuredInputs(undefined, "claude")).toBe(false);
    expect(supportsStructuredInputs({ skillsAttach: true } as never, "kimi")).toBe(true);
  });

  it("ne produit rien quand le prompt texte suffit", () => {
    expect(structuredTurnInputs(true, "P", [], [], null)).toBeUndefined();
    expect(structuredTurnInputs(false, "P", ["/i.png"], [], null)).toBeUndefined();
  });

  it("joint images, skills de plugin et SKILL.md du catalogue", () => {
    const inputs = structuredTurnInputs(true, "P", ["/i.png"], [{ name: "lint", path: "/s/lint", type: "mention" }],
      { name: "figures", path: "/s/figures/SKILL.md" });
    expect(inputs?.[0]).toEqual(expect.objectContaining({ type: "text" }));
    expect((inputs?.[0] as { text: string }).text.startsWith("P\n\n")).toBe(true);
    expect(inputs?.slice(1)).toEqual([
      { type: "local_image", path: "/i.png" },
      { type: "mention", name: "lint", path: "/s/lint" },
      { type: "skill", name: "figures", path: "/s/figures/SKILL.md" },
    ]);
  });
});

describe("providerTurnOptions", () => {
  it("n'envoie Fast, recherche web et dossiers additionnels qu'à Codex", () => {
    const turn = { model: "m", effort: "", permissionMode: "ask", fastMode: true, webSearch: true, additionalDirectories: ["/d"] };
    expect(providerTurnOptions({ provider: "codex", ...turn })).toEqual({
      model: "m", permissionMode: "ask", fastMode: true, webSearch: true, additionalDirectories: ["/d"],
    });
    expect(providerTurnOptions({ provider: "claude", ...turn })).toEqual({ model: "m", permissionMode: "ask" });
  });
});

describe("parseGoalCommand", () => {
  it("lit l'objectif, l'effacement et ignore le reste", () => {
    expect(parseGoalCommand("/goal")).toEqual({ arg: "", isClear: false });
    expect(parseGoalCommand("  /goal  finir la figure 3 ")).toEqual({ arg: "finir la figure 3", isClear: false });
    expect(parseGoalCommand("/goal STOP")).toEqual({ arg: "STOP", isClear: true });
    expect(parseGoalCommand("/goals")).toBeNull();
    expect(parseGoalCommand("fixe un /goal")).toBeNull();
  });
});

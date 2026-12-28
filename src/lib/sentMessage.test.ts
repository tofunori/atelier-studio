import { describe, expect, it } from "vitest";
import { promptWithAttachments, userBubbleAttachmentFields } from "./turnPayload";
import { passageQuestion, resentAttachments, rewordedText, sentMessage, sentMessageName, type UserEvent } from "./sentMessage";
import type { AgentEvent, ChatFileRef } from "./ws";

const PREVIEW = ".fig_thumbs/annotation-previews/pente_annot_1792458432.png";
const ENVELOPE = `${PREVIEW}
Annotations (badges numerotes sur l'image) :
1. axe trop serré
Figure source : /p/figures/pente.png`;
const PASSAGE = "/p/ch1.tex (L12) : « Le seuil vaut 0,6 »\nCommentaire : Pourquoi 0,6 ?";
const PASTED = "/app/pasted/coller-1787605830634.png";

const user = (fields: Partial<UserEvent>): UserEvent => ({ kind: "user", text: "", ...fields });

describe("sentMessage", () => {
  it("sépare les mots tapés, le passage cité, la figure annotée et les fichiers", () => {
    const sent = sentMessage(user({
      text: `Compare.\n\n${ENVELOPE}\n\n${PASSAGE}`,
      images: [{ name: "capture.png", path: "/tmp/capture.png" }, { name: "pente.png", path: `/p/${PREVIEW}` }],
      label: "ch1.tex (lines 12) · b.csv",
      files: [{ name: "ch1.tex", lines: "12" }, { name: "b.csv", path: "/p/b.csv" }],
    }));
    expect(sent.text).toBe("Compare.");
    expect(sent.passages.map((passage) => passage.comment)).toEqual(["Pourquoi 0,6 ?"]);
    expect(sent.figures).toEqual([{ name: "pente.png", envelope: ENVELOPE, image: { name: "pente.png", path: `/p/${PREVIEW}` } }]);
    expect(sent.pictures).toEqual([{ name: "capture.png", path: "/tmp/capture.png" }]);
    expect(sent.files).toEqual([{ name: "b.csv", path: "/p/b.csv" }]);
  });

  it("montre toutes les images, et en figure celle qui porte des notes", () => {
    const notes = [{ n: 1, text: "creux de 2012" }];
    const sent = sentMessage(user({ images: [
      { name: "coller-1787605830634.png", path: PASTED },
      { name: "carte.png", src: "blob:carte" },
      { name: "Cahier · Out[3]", path: "/app/pasted/coller-1787605830999.png", notes },
    ] }));
    expect(sent.pictures.map((picture) => picture.name)).toEqual(["Pasted image", "carte.png"]);
    expect(sent.figures).toMatchObject([{ name: "Cahier · Out[3]", notes }]);
    expect(sent.files).toEqual([]);
  });

  it("relit un message archivé avant la liste d'images", () => {
    // Un collage était rangé parmi les fichiers, sous son nom brut.
    const pasted = sentMessage(user({
      label: "coller-1787605830634.png · carte.png", imagePaths: [PASTED, "/p/carte.png"],
      files: [{ name: "coller-1787605830634.png", path: PASTED }, { name: "carte.png", path: "/p/carte.png", kind: "file" }],
    }));
    expect(pasted.pictures).toEqual([{ name: "Pasted image", path: PASTED }]);
    expect(pasted.files).toEqual([{ name: "carte.png", path: "/p/carte.png", kind: "file" }]);

    // Une figure annotée n'avait que son chemin d'aperçu.
    const figure = sentMessage(user({
      text: ENVELOPE, label: "pente_annot_1792458432.png", imagePaths: [`/p/${PREVIEW}`],
      files: [{ name: "pente_annot_1792458432.png", path: PREVIEW, kind: "file" }],
    }));
    expect(figure.figures[0].image?.path).toBe(`/p/${PREVIEW}`);
    expect([figure.pictures, figure.files]).toEqual([[], []]);

    // Plus ancien encore : des noms, sans chemin.
    const named = sentMessage(user({ label: "figS.png · notes.md", imagePaths: ["/p/figS.png"] }));
    expect(named.pictures).toEqual([{ name: "figS.png", path: "/p/figS.png" }]);
    expect(named.files).toEqual(["notes.md"]);
  });

  it("nomme l'image de l'iPhone sans son empreinte et reconnaît une automatisation", () => {
    const path = `/app/mobile-uploads/tel/${"a1".repeat(32)}-IMG_0412.jpg`;
    expect(sentMessage(user({ text: "Vois ça", imagePaths: [path] })).pictures).toEqual([{ name: "IMG_0412.jpg", path }]);
    const automated = sentMessage(user({ text: "Résume la nuit", label: "Automatisation" }));
    expect([automated.automated, automated.files]).toEqual([true, []]);
  });

  it("donne un nom à un message sans un mot", () => {
    const name = (fields: Partial<UserEvent>) => sentMessageName(sentMessage(user(fields)));
    expect(name({ text: "Bonjour", images: [{ name: "a.png" }] })).toBe("Bonjour");
    expect(name({ text: PASSAGE })).toBe("Pourquoi 0,6 ?");
    expect(name({ text: ENVELOPE })).toBe("pente.png");
    expect(name({ images: [{ name: "coller-1787605830634.png", path: PASTED }] })).toBe("Pasted image");
    expect(name({ label: "a.pdf", files: [{ name: "a.pdf" }] })).toBe("a.pdf");
  });
});

describe("rewordedText", () => {
  it("change les mots et garde ce qui les suit", () => {
    expect(rewordedText("Avant", " Après ")).toBe("Après");
    expect(rewordedText(`Avant\n\n${PASSAGE}`, "Après")).toBe(`Après\n\n${PASSAGE}`);
    expect(rewordedText(`Avant\n\n${ENVELOPE}\n\n${PASSAGE}`, "Après")).toBe(`Après\n\n${ENVELOPE}\n\n${PASSAGE}`);
  });

  it("change la question posée sur un passage seul", () => {
    expect(passageQuestion(PASSAGE)).toBe("Pourquoi 0,6 ?");
    expect(rewordedText(PASSAGE, "D'où vient 0,6 ?")).toBe(PASSAGE.replace("Pourquoi 0,6 ?", "D'où vient 0,6 ?"));
    const emptied = rewordedText(PASSAGE, " ");
    expect(sentMessage(user({ text: emptied })).passages[0]).toMatchObject({ quote: "Le seuil vaut 0,6", comment: "" });
    // Sans question, avec des mots ou à côté d'une autre annotation : les mots se tapent au-dessus.
    expect(rewordedText(emptied, "Après")).toBe(`Après\n\n${emptied}`);
    for (const text of [emptied, `Avant\n\n${PASSAGE}`, `${PASSAGE}\n\n${PASSAGE}`, `${ENVELOPE}\n\n${PASSAGE}`]) {
      expect(passageQuestion(text)).toBeNull();
    }
  });
});

describe("resentAttachments", () => {
  const texts = (event: AgentEvent | undefined) => resentAttachments(event).map((attachment) => attachment.text);

  it("un message sans pièce jointe repart seul", () => {
    expect(resentAttachments(user({ text: "Avant", ts: 1 }))).toEqual([]);
    expect(resentAttachments(undefined)).toEqual([]);
    expect(resentAttachments({ kind: "text", text: "R" })).toEqual([]);
  });

  it("garde images, fichiers et collages, à l'écran et pour l'agent", () => {
    const original = user({
      text: "Avant", ts: 1,
      images: [{ name: "coller-1787605830634.png", path: PASTED, src: "data:image/png;base64,xyz" },
        { name: "carte.png", path: "/p/carte.png", notes: [{ n: 1, text: "déplacer" }] }],
      label: "b.csv (lines 3-9)", files: [{ name: "b.csv", path: "/p/b.csv", lines: "3-9" }],
      pastes: [{ name: "Collage", text: "ligne 1\nligne 2" }],
    });
    const { images, label, files, pastes } = original;
    expect(userBubbleAttachmentFields(resentAttachments(original), "/p")).toEqual({ images, label, files, pastes });
    expect(promptWithAttachments("Après", resentAttachments(original))).toBe([
      `Image jointe (chemin local, lisible avec Read) : ${PASTED}`,
      "Image jointe (chemin local, lisible avec Read) : /p/carte.png\n1. déplacer",
      "Fichier joint (chemin local, lisible avec Read) : /p/b.csv (lignes 3-9)",
      "ligne 1\nligne 2",
      "Après",
    ].join("\n\n"));
  });

  it("une note du Word, modifiée puis renvoyée, repart avec son passage", () => {
    const text = "/p/these.docx (p307) : « La neige réfléchit »\nCommentaire : Ajoute une référence";
    const original = user({ text, ts: 1, label: "these.docx", files: [{ name: "these.docx", path: "/p/these.docx", kind: "file" }] });
    const again = promptWithAttachments(rewordedText(text, "Cite Warren 1982"), resentAttachments(original));
    expect(again).toContain("« La neige réfléchit »\nCommentaire : Cite Warren 1982");
    expect(again).not.toContain("Ajoute une référence");
  });

  it("une référence et un commentaire de relecteur gardent leur carte", () => {
    const files: ChatFileRef[] = [
      { name: "@smith2024", kind: "zotero", title: "Glacier darkening", journal: "The Cryosphere", year: "2024" },
      { name: "ch1.docx", kind: "review", review: { author: "Relecteur", n: 1, total: 3, comment: "Préciser le seuil." } },
    ];
    const attachments = resentAttachments(user({ text: "Q", files }));
    expect(userBubbleAttachmentFields(attachments, "/p").files).toEqual(files);
    expect(attachments[0].text).toBe("Référence jointe : Glacier darkening (@smith2024, The Cryosphere, 2024)");
    expect(attachments[1].text).toContain("Commentaire de Relecteur : Préciser le seuil.");
  });

  it("ne répète ni les notes restées dans le texte, ni une image rangée parmi les fichiers", () => {
    const figure = user({ text: ENVELOPE, images: [{ name: "pente.png", path: `/p/${PREVIEW}`, notes: [{ n: 1, text: "axe trop serré" }] }] });
    expect(texts(figure)).toEqual([`Image jointe (chemin local, lisible avec Read) : /p/${PREVIEW}`]);
    const archived = user({ label: "carte.png", imagePaths: ["/p/carte.png"], files: [{ name: "carte.png", path: "/p/carte.png", kind: "file" }] });
    expect(texts(archived)).toEqual(["Fichier joint (chemin local, lisible avec Read) : /p/carte.png"]);
    expect(userBubbleAttachmentFields(resentAttachments(archived), "/p")).not.toHaveProperty("images");
  });

  it("les annotations écrites dans le texte ne deviennent pas des pièces jointes", () => {
    expect(resentAttachments(user({ text: `${PASSAGE}\n\ncorrige` }))).toEqual([]);
  });
});

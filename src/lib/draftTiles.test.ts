import { describe, expect, it } from "vitest";
import type { DraftAttachment } from "./chatDraftStore";
import { draftTiles, fitTiles, pageText, retouched, takesComment, TILE_MAX } from "./draftTiles";

const DOC = "/Documents/Thèse/revCK.docx";
const note = (place: string, quote = "passage", comment = "note") => `${DOC} (${place}) : « ${quote} »\nCommentaire : ${comment}`;
const file = (name: string, more: Partial<DraftAttachment> = {}): DraftAttachment =>
  ({ name, lines: null, kind: "file", path: `/p/${name}`, text: `Fichier : /p/${name}`, ...more });
const word = (place: string, comment?: string) => file("revCK.docx", { path: DOC, text: note(place, "passage", comment) });

describe("une tuile par pièce", () => {
  it("garde l'ordre, et groupe les extraits d'une même source", () => {
    const quote = (lines: string): DraftAttachment => ({ name: "will2020.pdf", lines, kind: "quote", text: `extrait ${lines}` });
    expect(draftTiles([
      word("p12"),
      quote("12"),
      { name: "Collage 1", lines: "3", kind: "paste", text: "a\nb\nc" },
      file("fig3.png"),
      { name: "coller.png", lines: null, text: "img", imageUrl: "data:image/png;base64,x" },
      file("obs.csv"),
      quote("40"),
      word("p16"),
    ])).toMatchObject([
      { kind: "note", index: 0 }, { kind: "other", indexes: [1, 6] }, { kind: "other", indexes: [2] },
      { kind: "picture", index: 3 }, { kind: "picture", index: 4 }, { kind: "file", index: 5 }, { kind: "note", index: 7 },
    ]);
  });
  it("un passage joint sans un mot est un passage, pas un fichier", () => {
    const [tile] = draftTiles([file("a.pdf", { text: "/p/a.pdf (p.4) : « ses grains grossissent »", lines: "4", kind: "quote" })]);
    expect(tile).toMatchObject({ kind: "note", card: { location: "p. 4", quote: "ses grains grossissent", comment: "" } });
  });
  it("un passage de .tex porte ses lignes", () => {
    const [tile] = draftTiles([{ name: "results.tex", lines: "82-91", text: "Second passage" }]);
    expect(tile).toMatchObject({ kind: "note", card: { location: "L82–91", quote: "Second passage", comment: "" } });
  });
});

describe("retoucher une note", () => {
  const comment = (attachment: DraftAttachment) => {
    const [tile] = draftTiles([attachment]);
    return tile.kind === "note" ? tile.card.comment : null;
  };
  it("seule la note change dans ce qui part, et la page reconnaît toujours la sienne", () => {
    const before = word("p12", "Par été ?");
    const after = retouched(retouched(before, "Par an ?"), "Par an, dis-le");
    expect(after.text).toBe(note("p12", "passage", "Par an, dis-le"));
    expect(pageText(before)).toBe(before.text);
    expect(pageText(after)).toBe(before.text);
  });
  it("vidée, elle redevient un passage sans note ; ajoutée, elle suit le passage", () => {
    expect(retouched(word("p12"), "  ").text).toBe(note("p12", "passage", "(voir passage)"));
    const bare = file("a.pdf", { text: "/p/a.pdf (p.4) : « ses grains »", kind: "quote" });
    expect(comment(retouched(bare, "lesquels ?"))).toBe("lesquels ?");
  });
  it("sur plusieurs lignes, elle garde les siennes", () => {
    expect(comment(retouched(word("p12"), "un\ndeux"))).toBe("un\ndeux");
  });
  it("un extrait de LaTeX sans enveloppe n'a pas de place pour une note", () => {
    expect(takesComment({ name: "results.tex", lines: "82-91", text: "Second passage" })).toBe(false);
    expect(takesComment(word("p12"))).toBe(true);
  });
});

describe("une seule rangée", () => {
  it("tout tient : chacune à sa largeur", () => {
    expect(fitTiles([200, 80, 52], 700, 8, 52)).toEqual({ shown: 3, max: TILE_MAX });
  });
  it("les longues se resserrent avant qu'une seule parte sous « + n »", () => {
    // 480, moins 24 d'espaces, 80 et 52 : 324 pour les deux longues.
    expect(fitTiles([200, 200, 80, 52], 480, 8, 52)).toEqual({ shown: 4, max: 162 });
  });
  it("ce qui ne tient pas laisse la place du « + n »", () => {
    expect(fitTiles(Array(7).fill(200), 690, 8, 52)).toEqual({ shown: 4, max: 151 });
    expect(fitTiles(Array(7).fill(200), 348, 8, 52)).toEqual({ shown: 2, max: 140 });
  });
  it("il en reste toujours une, aussi étroite que la boîte", () => {
    expect(fitTiles([200, 200], 180, 8, 52)).toEqual({ shown: 1, max: 120 });
  });
  it("une boîte pas encore à l'écran ne cache rien", () => {
    expect(fitTiles([0, 0, 0], 0, 8, 52)).toEqual({ shown: 3, max: TILE_MAX });
  });
});

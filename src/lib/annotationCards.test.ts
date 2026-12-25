import { expect, it } from "vitest";
import { annotationCards } from "./annotationCards";

const cards = (text: string) => annotationCards(text).cards.map((card) => [card.name, card.location, card.quote, card.comment]);

it("un message ordinaire, ou une enveloppe incomplète, reste tel quel", () => {
  for (const value of ["Explique ceci", "notes.md (p.1) : « Citation sans enveloppe complète »"]) {
    expect(annotationCards(value)).toEqual({ prompt: value, cards: [] });
  }
});

it("Word : le paragraphe, ou la plage, après les mots tapés", () => {
  const doc = "/Documents/Thèse/Chapitre1 revCK.docx";
  const text = `Revoir ces deux points.\n\n${doc} (p12) : « 0.0021/summer »\nCommentaire : Par été ou par an ?\n\n${doc} (p14-p15) : « seven summers »\nCommentaire : (voir passage)`;
  expect(annotationCards(text).prompt).toBe("Revoir ces deux points.");
  expect(cards(text)).toEqual([
    ["Chapitre1 revCK.docx", "¶ 12", "0.0021/summer", "Par été ou par an ?"],
    ["Chapitre1 revCK.docx", "¶ 14–15", "seven summers", ""],
  ]);
});

it("Word : le commentaire d'un relecteur, et la réponse qu'on lui prépare", () => {
  const doc = "/Documents/GEO1063/TP6.docx";
  const { cards: read } = annotationCards([
    `${doc} (p12, bulle de Thierry) : « le schéma »\nCommentaire : Compare avec l'énoncé`,
    `${doc} (bulle de Christophe) : « 0,6 »\nCommentaire : (voir passage)`,
    `${doc} (p13, brouillon de réponse à Christophe) : « à nuancer »\nCommentaire : Plus court`,
  ].join("\n\n"));
  expect(read.map((card) => [card.location, card.bubble, card.draft ?? false, card.comment])).toEqual([
    ["¶ 12", "Thierry", false, "Compare avec l'énoncé"],
    ["", "Christophe", false, ""],
    ["¶ 13", "Christophe", true, "Plus court"],
  ]);
  // « bulle de » n'est lu que pour un .docx.
  expect(annotationCards("notes.md (bulle de X) : « a »\nCommentaire : b").cards[0]?.bubble).toBeUndefined();
});

it("un fichier de code se lit quand il porte ses lignes", () => {
  expect(cards("/p/scripts/tendance.R (L120-134) : « fit <- lmer(albedo ~ year) »\nCommentaire : Pourquoi REML ici ?"))
    .toEqual([["tendance.R", "L120–134", "fit <- lmer(albedo ~ year)", "Pourquoi REML ici ?"]]);
  const loose = "Regarde run.sh : « ok »\nCommentaire : rien";
  expect(annotationCards(loose)).toEqual({ prompt: loose, cards: [] });
});

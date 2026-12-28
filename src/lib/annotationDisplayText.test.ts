import { expect, it } from 'vitest';
import { followUp, roundRequest } from '../../gallery/src/studio/features/latex/revision_round';
import { annotationDisplayText } from './annotationDisplayText';
import type { DraftAttachment } from './chatDraftStore';
import { draftTiles } from './draftTiles';
import { formatNotebookSelectionCitation } from './notebook';
import { parseAttachment, savedImageAttachment } from './composerAttachments';
import { sentMessage } from './sentMessage';
import { userBubbleAttachmentFields } from './turnPayload';
const annotation = {name:'main.pdf',lines:null,text:'main.pdf (p.7) : « Passage sélectionné »\nCommentaire : Pourquoi ce seuil ?',pdfAnnotation:{origin:'http://localhost',rel:'main.pdf',id:'a1'}};
it('shows the passage and comment for an attachment-only direct send',()=>{
  expect(annotationDisplayText('',[annotation])).toBe(annotation.text);
});
it('keeps the typed prompt and every annotation, excluding ordinary file instructions',()=>{
  const second={...annotation,text:'Second passage\nCommentaire : À préciser',pdfAnnotation:{origin:'http://localhost',rel:'main.pdf',id:'a2'}};
  expect(annotationDisplayText('Vérifie',[annotation,second,{name:'data.csv',lines:null,text:'Read data.csv'}])).toBe(`Vérifie\n\n${annotation.text}\n\n${second.text}`);
  expect(annotationDisplayText('',[{name:'data.csv',lines:null,text:'Read data.csv'}])).toBe('');
});

// Une pièce telle que l'app la range : avec le chemin que donne le Word, sinon
// lue dans son texte.
const joined = (text: string, path?: string): DraftAttachment =>
  ({ ...parseAttachment(text), ...(path ? { path, name: path.split('/').pop()!, kind: 'file' as const } : {}) });
const DOC = '/Documents/Thèse/Projet de these.docx';
const CASES: [from: string, attachment: DraftAttachment][] = [
  ['une note du Word', joined(`${DOC} (p307) : « La neige fraîche réfléchit »\nCommentaire : Ajoute une référence`, DOC)],
  ['un passage du Word, sans note', joined(`${DOC} (p307-p309) : « La neige »\nCommentaire : (voir passage)`, DOC)],
  ['un commentaire du Word', joined(`${DOC} (p12, bulle de Christophe) : « à nuancer »\nCommentaire : Je réponds quoi ?`, DOC)],
  ['un surlignage de PDF et sa note', joined('/p/Will 2020.pdf (p.4) : « ses grains grossissent »\nCommentaire : lesquels ?')],
  ['un passage de PDF, sans note', joined('/p/Will 2020.pdf (p.4) : « ses grains grossissent » ')],
  ['un commentaire de copie, posé sur la page', joined('/p/TP 2.pdf (p. 3) : «  »\nCommentaire : Attention aux unités')],
  ['des lignes de code, sans note', joined('/p/scripts/tendance.R (L12-14) : « fit <- lmer(\n  albedo ~ year) »')],
  ['une cellule de cahier et sa note', joined(`${formatNotebookSelectionCitation('analyses/albedo.ipynb', 5, 'code', 'x = 1\ny = 2', [2, 3])}\nCommentaire : Pourquoi 2 ?`)],
  ['une sortie de cahier, sans note', joined(formatNotebookSelectionCitation('albedo.ipynb', 7, 'output', '0.42'))],
];

it.each(CASES)('ce que montrait la boîte, le message envoyé le montre : %s', (_from, attachment) => {
  const [tile] = draftTiles([attachment]);
  expect(tile.kind).toBe('note');
  for (const typed of ['', 'Regarde ça.']) {
    const sent = sentMessage({ kind: 'user', text: annotationDisplayText(typed, [attachment]), ...userBubbleAttachmentFields([attachment], '/p') });
    expect(sent.text).toBe(typed);
    expect(sent.passages).toEqual([tile.kind === 'note' && tile.card]);
    // Son document n'est pas nommé une seconde fois.
    expect(sent.files).toEqual([]);
  }
});

it('toutes les notes se lisent ensemble ; un collage et une révision gardent leur carte', () => {
  const others: DraftAttachment[] = [
    { ...CASES[0][1], name: 'Collage 1', kind: 'paste' },
    { ...CASES[0][1], kind: 'review' },
savedImageAttachment('blob:f', '/tmp/f.png', { name: 'Figure 2.4', word: true, notes: [{ n: 0, text: 'Agrandis' }], text: `${DOC} (p40) : figure « Figure 2.4. Pentes »\nCommentaire : Agrandis` }),
  ];
  const { passages, text } = sentMessage({ kind: 'user', text: annotationDisplayText('Traite-les.', [...CASES.map(([, attachment]) => attachment), ...others]) });
  expect(text).toBe('Traite-les.');
  expect(passages).toHaveLength(CASES.length);
});

// Les rondes sont écrites par la page elle-même : si ses mots changent, l'essai
// le dit. Ceux des réponses sous une note sont gardés par agent_notes.test.mts et
// pdf_annotations.test.mts (gallery/tests/unit).
const TEX = '/p/these/main.tex';
const note = (id: string, from: number, to: number, text: string, comment: string) =>
  ({ id, number: 1, from: { line: from, ch: 0 }, to: { line: to, ch: 4 }, text, comment });
const bubble = (text: string) => {
  const attachment = parseAttachment(text);
  return sentMessage({ kind: 'user', text: annotationDisplayText('', [attachment]), ...userBubbleAttachmentFields([attachment], '/p') });
};

it.each([
  ['sous une note de l’agent, dans le .tex', 'Réponse sur ta note [a1] dans main.tex (lignes 5-7) : Ren 2021.\n\nVoir aussi (p. 4).\n\nPassage : « Le seuil vaut 0,6 »\nTa note : Quelle source ?\n\nRéponds sous la note avec l\'outil atelier_annotate, action reply (path « /p/these/main.tex », id « a1 ») ; ajoute suggestion si tu proposes une nouvelle réécriture du passage.', 'L5–7', 'Ren 2021.\n\nVoir aussi (p. 4).'],
  ['à sa question, dans une ronde', followUp(TEX, { id: 'r1', n: 2 }, note('c1', 4, 4, 'Le seuil vaut 0,6', ''), 'answer', 'Ren 2021'), '', 'Ren 2021'],
  ['pour une autre proposition, sans un mot', followUp(TEX, { id: 'r1', n: 2 }, note('c1', 4, 4, 'Le seuil vaut 0,6', 'Plus court'), 'again', ''), '', 'Nouvelle proposition'],
  ['sous une note de l’agent, dans un PDF', 'Réponse sur ta note [a1p3] dans main.tex (p. 3) : Et pour 2023 ?\n\nPassage : « Le seuil vaut 0,6 »\nTa note : Source ?\n\nRéponds sous la note avec l\'outil atelier_annotate, action reply (path « /p/these/main.tex », id « a1p3 »). Ne modifie pas le fichier.', 'p. 3', 'Et pour 2023 ?'],
])('une réponse montre ses mots et le passage, pas la consigne : %s', (_case, text, location, comment) => {
  const sent = bubble(text);
  expect(sent).toMatchObject({ text: '', files: [], passages: [{ path: TEX, name: 'main.tex', location, quote: 'Le seuil vaut 0,6', comment }] });
});

it('une ronde montre toutes ses notes', () => {
  const notes = [note('c1', 4, 4, 'Le seuil vaut 0,6', 'Pourquoi ?\n\nEt en 2023 ?'), note('c2', 11, 13, 'Les feux', ''), note('c3', 20, 20, 'La pente', 'Plus court')];
  const sent = bubble(roundRequest(TEX, { id: 'r1', n: 2 }, notes, ['1 · Méthode', '', 'Résumé']));
  expect(sent.text).toBe("Ronde d'annotations 2 sur main.tex : 3 notes.");
  expect(sent.files).toEqual([]);
  expect(sent.passages.map((card) => [card.location, card.quote, card.comment])).toEqual([
    ['L5', 'Le seuil vaut 0,6', 'Pourquoi ?\n\nEt en 2023 ?'], ['L12–14', 'Les feux', ''], ['L21', 'La pente', 'Plus court'],
  ]);
});

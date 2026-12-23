// Notes d'un relecteur (reviewer_notes.ts) : fusion avec le store, version à
// accepter, mots de la bulle et copie à laquelle son retour est comparé.
import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";
import {JSDOM} from "jsdom";

const out = await build({entryPoints: [fileURLToPath(new URL("../../src/studio/features/latex/reviewer_notes.ts", import.meta.url))],
  bundle: true, write: false, format: "esm"});
const review = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0]!.text).toString("base64")}`);

const HIS = "The snow line rose at the end of summer.";
const edit = (extra: object = {}, info: object = {}) => ({id: "rvaaaa-e1", by: "reviewer", author: "Camille Roy", text: "The snow line rose.", comment: HIS,
  review: {rev: "aaaa", kind: "edit", state: "todo", readAt: 10,
    edit: {status: "apply", before: "The snow line rose.", after: HIS, latex: HIS, base: "The snow line rose.", ...info}, ...extra}});
const claude = {id: "m1", by: "agent", text: "Plus court.", suggest: {text: "The snow line rose in late summer."}, at: 100};

test("sa version s'accepte tant que le passage n'a pas bougé", () => {
  assert.deepEqual(review.reviewerSuggestion(edit()), {text: HIS, his: true});
  assert.deepEqual(review.reviewerSuggestion(edit({}, {after: "", latex: ""})), {text: "", his: true}, "une phrase supprimée s'accepte aussi");
  assert.equal(review.reviewerSuggestion({...edit(), text: "The snow line rose by 4 m."}), null, "passage retouché depuis : à relire");
  assert.equal(review.isOutdated({...edit(), text: "The snow line rose by 4 m."}), true);
  assert.equal(review.reviewerSuggestion(edit({}, {status: "changed", latex: null})), null);
  assert.equal(review.reviewerSuggestion(edit({state: "done"})), null);
});

test("la variante de Claude passe devant ; refusée, sa version revient", () => {
  const note = {...edit(), thread: [claude]};
  assert.equal(review.reviewerSuggestion(note).text, claude.suggest.text);
  assert.deepEqual(review.reviewerSuggestion({...note, review: {...note.review, refused: 200}}), {text: HIS, his: true});
});

test("ce qu'une retouche est devenue se lit au survol", () => {
  const label = (extra: object, info: object = {}) => review.reviewerState(edit(extra, info)).label;
  assert.equal(label({state: "done"}), "Déjà dans ton texte");
  assert.equal(label({state: "done", stateAt: 5, accepted: 5}), "Acceptée");
  assert.equal(label({state: "done", stateAt: 9, refused: 9, accepted: 5}), "Ton texte gardé");
  assert.equal(label({state: "done", stateAt: 9, refused: 5}), "Réglée", "variante de Claude refusée, puis retouche réglée à la main");
  assert.equal(label({}, {status: "changed", latex: null, why: {kind: "cite", what: "Roy (2021)"}}), "Citation à préciser : Roy (2021)");
  assert.equal(label({}, {status: "changed", latex: null}), "Tu as changé ces mots depuis l’envoi");
});

test("une lecture plus récente change la place et la proposition, jamais un geste", () => {
  const local = {...edit({stateAt: 30, state: "agenda", chatAt: 40}), from: {line: 1, ch: 0}, to: {line: 1, ch: 19}};
  const stored = {...edit({readAt: 20, state: "todo"}, {latex: "Nouvelle version."}), text: "Ailleurs.", from: {line: 8, ch: 0}, to: {line: 8, ch: 9}};
  assert.deepEqual(review.mergeReview(local, stored), {reading: true, gesture: false});
  assert.equal(local.text, "Ailleurs.");
  assert.equal(local.from.line, 8);
  assert.equal(local.review.edit.latex, "Nouvelle version.");
  assert.equal((local.review as {state?: string}).state, "agenda");
  assert.equal((local.review as {chatAt?: number}).chatAt, 40);
});

test("un geste fait ailleurs arrive ; une vieille lecture ne déplace rien", () => {
  const local = {...edit(), from: {line: 1, ch: 0}, to: {line: 1, ch: 19}};
  const stored = {...edit({readAt: 5, state: "done", stateAt: 50}), text: "Avant.", from: {line: 0, ch: 0}, to: {line: 0, ch: 6}};
  assert.deepEqual(review.mergeReview(local, stored), {reading: false, gesture: true});
  assert.equal(local.review.state, "done");
  assert.equal(local.from.line, 1);
  assert.deepEqual(review.mergeReview(local, stored), {reading: false, gesture: false}, "rien de neuf la deuxième fois");
});

test("« déjà dans ton texte » vient de la lecture tant que rien n'est décidé", () => {
  const local = edit();
  review.mergeReview(local, edit({readAt: 20, state: "done"}, {status: "done", latex: null}));
  assert.equal(local.review.state, "done");
  const back = edit({readAt: 20, state: "done"});
  review.mergeReview(back, edit({readAt: 30, state: "todo"}));
  assert.equal(back.review.state, "todo", "le passage a encore changé : elle se rouvre");
});

test("à quelle copie son retour est comparé, et ce que Thierry peut en dire", () => {
  const acts = (sent: unknown) => review.comparedTo({sent})?.actions.map((action: {act: string}) => action.act);
  assert.equal(review.comparedTo({}), null, "lu avant qu'Atelier ne cherche la copie");
  assert.deepEqual(acts(null), ["pick"]);
  assert.deepEqual(acts({name: "Article.docx", exact: true}), ["pick"]);
  assert.deepEqual(acts({name: "Article.docx", exact: false}), ["confirm", "pick"]);
  assert.match(review.comparedTo({sent: {name: "Article.docx", exact: false}}).text, /sans suivi n’ont pas été cherchées : Article\.docx/);
});

test("la bulle : place dans la ronde, retouche en relecture, changement sans suivi", () => {
  const {document} = new JSDOM("").window;
  const calls: string[] = [];
  const actions = Object.fromEntries(["tick", "chat", "send", "cancel", "draft", "accept", "refuse", "nav", "seen"]
    .map(name => [name, (value?: unknown) => calls.push(value === undefined ? name : `${name}:${String(value)}`)]));
  const show = (note: object, view: object = {}) =>
    review.reviewerBubble(document, {note, number: 4, index: 4, total: 13, composing: false, draft: "", ...view}, actions) as HTMLElement;
  const open = show(edit());
  assert.equal(open.querySelector(".texv-pos")!.textContent, "4 / 13");
  open.querySelector<HTMLButtonElement>(".texv-next")!.click();
  open.querySelector<HTMLButtonElement>(".texv-accept")!.click();
  open.querySelector<HTMLButtonElement>(".texv-refuse")!.click();
  assert.deepEqual(calls, ["nav:1", "accept", "refuse"]);

  const reading = show({...edit(), text: "The snow line rose by 4 m."}, {reading: true});
  assert.equal(reading.querySelector<HTMLButtonElement>(".texv-accept")!.disabled, true, "rien à écrire avant que sa version soit refaite");
  assert.equal(reading.querySelector(".texv-why"), null);

  const past = show(edit({state: "done", stateAt: 5, accepted: 5}), {index: 0, total: 0});
  assert.equal(past.querySelector(".texv-pop-nav"), null, "hors de la ronde : pas de position");

  const silent = show(edit({}, {untracked: true}), {compared: "Article.docx"});
  assert.equal(silent.querySelector<HTMLElement>(".texv-pop-note")!.title, "Changé sans suivi · vu en comparant à Article.docx");
  const lost = show(edit({}, {status: "changed", latex: null, why: {kind: "lost"}}));
  assert.equal(lost.querySelector(".texv-why")!.textContent, "Passage introuvable");
  assert.ok(lost.querySelector(".texv-chat"), "Claude peut la reprendre");
  const mine = show(edit({}, {status: "changed", latex: null, why: {kind: "mine"}}));
  assert.equal(mine.querySelector(".texv-why"), null, "la couleur suffit à dire que le texte a changé");
});

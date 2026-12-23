// Le renvoi en Word (reviewer_send.ts) : ce que la fiche dit du fichier écrit,
// et ce qu'elle demande avant de l'écrire.
import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";

const out = await build({entryPoints: [fileURLToPath(new URL("../../src/studio/features/latex/reviewer_send.ts", import.meta.url))],
  bundle: true, write: false, format: "esm"});
const {changesText, sentLines, leftRow, createReviewerSend} = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0]!.text).toString("base64")}`);

const none = {changed: 0, added: 0, removed: 0, listed: 0, unlisted: 0};
const sent = (more: object = {}) => ({at: 1, date: "2026-12-23", name: "Article_2026-12-23.docx", to: "Camille Roy", tracked: false,
  from: {name: "Article_2026-12-18_CR.docx"}, counts: none, absent: [], left: [], numbers: null, path: "/p/Article_2026-12-23.docx", ...more});

test("ce qui a changé se compte en passages et en références", () => {
  assert.equal(changesText(none), "Aucun changement");
  assert.equal(changesText({...none, changed: 1}), "1 passage changé");
  assert.equal(changesText({...none, changed: 9, added: 2, removed: 1}), "12 passages changés");
  assert.equal(changesText({...none, unlisted: 1}), "1 référence changée");
  assert.equal(changesText({...none, listed: 2, unlisted: 1}), "3 références changées");
  assert.equal(changesText({...none, added: 1, listed: 1}), "1 passage et 1 référence changés");
});

test("la fiche ne dit que ce qu'il faut savoir avant l'envoi", () => {
  const said = (more?: object) => sentLines(sent(more)).map(({text, file}: {text: string; file?: string}) => [text, file].filter(Boolean).join(" "));
  assert.deepEqual(said(), ["Article_2026-12-23.docx", "Aucun changement depuis Article_2026-12-18_CR.docx"]);
  assert.deepEqual(said({numbers: "old", path: null, absent: [{reviewer: "Camille Roy", comments: 2}, {reviewer: "Lou Tremblay", comments: 1}]}).slice(2), [
    "Numéros des figures et des équations : ceux d’avant tes dernières retouches.",
    "2 commentaires de Camille n’y sont pas.",
    "1 commentaire de Lou n’y est pas.",
    "Ce fichier n’est plus à sa place.",
  ]);
});

test("un passage à reprendre dans Word mène à sa ligne, s'il en a une", () => {
  const opened: Array<[string, number]> = [];
  const row = (left: object) => leftRow(left, (path: string, line: number) => opened.push([path, line]));
  const figure = row({why: "figure", file: "/p/sections/results.tex", line: 42, text: "Annual mass balance"});
  assert.equal(figure.label, "Annual mass balance");
  assert.equal(figure.hint, "results.tex · l. 42 · Figure");
  assert.equal(figure.stays, true, "la liste reste là pour le suivant");
  figure.run();
  assert.deepEqual(opened, [["/p/sections/results.tex", 42]]);
  const extra = row({why: "extra", text: "We thank the reviewers."});
  assert.equal(extra.hint, "N’est plus dans le LaTeX");
  assert.equal(extra.run, undefined);
  assert.equal(row({why: "image", file: "/p/main.tex", line: 7, text: "figures/snowline.pdf"}).label, "snowline.pdf");
  assert.equal(row({why: "table", file: "/p/main.tex", line: 7, text: ""}).label, "Tableau", "sans texte, sa nature le nomme");
  assert.equal(row({why: "inconnu", text: ""}).label, "À vérifier");
});

/** Une page dont le serveur répond, dans l'ordre, `answers` ; `compiles` : ce
 *  que donne la compilation. */
function desk(answers: Array<object | Error>, {saves = true, compiles = true} = {}) {
  const asked: Array<Record<string, string>> = [], steps: string[] = [], errors: string[] = [];
  let card: {says?: Array<{text: string}>; rows?: Array<{label: string; run?(): void}>} | null = null;
  let picked: ((file: object) => void) | null = null;
  const send = createReviewerSend({
    window: {navigator: {platform: "Linux x86_64"}},
    card: {open: (content: object) => { card = content; }, close: () => { card = null; }, asks: () => Boolean(card)},
    ask: async (_route: string, query: Record<string, string>) => {
      asked.push(query);
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return answer;
    },
    working: (words = "") => { steps.push(words); },
    choose: (then: (file: object) => void) => { picked = then; },
    saveSource: async () => saves,
    compile: async () => compiles,
    openFile: () => undefined,
    onSent: async () => { steps.push("inscrit"); },
    onError: (message: string) => { errors.push(message); },
  });
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  const press = async (label: string) => {
    const row = card?.rows?.find(each => each.label === label);
    assert.ok(row?.run, `« ${label} » dans la fiche`);
    card = null;
    row.run();
    await settle();
  };
  return {send, asked, steps, errors, press, settle, card: () => card, pick: async (file: object) => { picked?.(file); await settle(); }};
}

test("le texte ouvert s'enregistre d'abord ; refusé, rien ne part", async () => {
  const refused = desk([], {saves: false});
  refused.send.menu();
  await refused.press("Texte propre");
  assert.deepEqual(refused.asked, []);
  assert.deepEqual(refused.steps, ["Écriture…", ""], "la page a déjà dit pourquoi");
  assert.equal(refused.card(), null);

  const clean = desk([{ok: true, sent: sent()}]);
  clean.send.menu();
  await clean.press("Avec mes changements en suivi");
  assert.deepEqual(clean.asked, [{tracked: "true"}]);
  assert.deepEqual(clean.steps, ["Écriture…", "inscrit", ""]);
  assert.equal(clean.card()?.says?.[0]?.text, "Article_2026-12-23.docx");
});

test("des numéros plus vieux que le texte se recompilent ; sinon la fiche demande", async () => {
  const works = desk([{ok: false, compile: true}, {ok: true, sent: sent()}]);
  works.send.menu();
  await works.press("Texte propre");
  assert.deepEqual(works.asked, [{tracked: "false"}, {tracked: "false", numbers: "fresh"}]);
  assert.deepEqual(works.steps, ["Écriture…", "Compilation…", "Écriture…", "inscrit", ""]);

  const broken = desk([{ok: false, compile: true}, {ok: true, sent: sent({numbers: "old"})}], {compiles: false});
  broken.send.menu();
  await broken.press("Texte propre");
  assert.match(broken.card()?.says?.[0]?.text || "", /^Le document ne compile pas/);
  await broken.press("Envoyer quand même");
  assert.deepEqual(broken.asked.at(-1), {tracked: "false", numbers: "old"});
});

test("ce qui est tranché reste tranché d'une question à l'autre", async () => {
  const asks = desk([
    {ok: false, unsaved: ["/p/sections/methods.tex"]},
    {ok: false, between: [{id: "aa", name: "Article_16.docx", why: "text", said: "2026-12-10T09:00"}, {id: "bb", name: "Article_20.docx", why: "talk", said: "2026-12-19T17:35"}]},
    {ok: true, sent: sent()},
  ]);
  asks.send.menu();
  await asks.press("Avec mes changements en suivi");
  assert.equal(asks.card()?.says?.[0]?.text, "methods.tex a des changements non enregistrés : ils manqueraient au Word.");
  await asks.press("Envoyer sans eux");
  assert.deepEqual(asks.card()?.rows?.map(({label}) => label), ["Article_16.docx", "Article_20.docx", "Choisir un autre Word…"]);
  await asks.press("Article_20.docx");
  assert.deepEqual(asks.asked.at(-1), {tracked: "true", from: "bb", as_saved: "true"});
});

test("aucun Word connu : on en choisit un, et il sert de départ", async () => {
  const unknown = desk([Object.assign(new Error("Aucun Word de ce manuscrit n'est connu."), {status: 404}), {ok: true, sent: sent()}]);
  unknown.send.menu();
  await unknown.press("Texte propre");
  await unknown.press("Choisir un Word…");
  await unknown.pick({name: "Article.docx", arrayBuffer: async () => new ArrayBuffer(4)});
  assert.deepEqual(unknown.asked.at(-1), {tracked: "false", name: "Article.docx"});
  assert.deepEqual(unknown.errors, []);

  const broken = desk([Object.assign(new Error("Ce fichier n'est pas un document Word."), {status: 400})]);
  broken.send.menu();
  await broken.press("Texte propre");
  assert.deepEqual(broken.errors, ["Word non écrit : Ce fichier n'est pas un document Word."]);
  assert.deepEqual(broken.steps, ["Écriture…", ""], "le bouton se rend");
});

// Ce que serait le texte vivant sans l'agent (2026-12-23) : c'est à ce texte que
// la revue compare l'écran. « Tout refuser » remettait celui d'avant l'agent et
// effaçait ce que l'auteur avait écrit depuis, sur l'écran et sur le disque.
// Ici, des cas lisibles, puis des histoires au hasard (`review_stories.mts`).
import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import {Passages, rangesOf} from "../../src/browser/cm6/passages.ts";
import type {ReviewHistory, ReviewPassage} from "../../src/studio/core/review_authors.ts";
import {judge, tell, tellCode} from "./review_stories.mts";

const bundle = await readFile(new URL("../../assets/studio_core.bundle.js", import.meta.url), "utf8");
/** Une page neuve : elle n'a encore rien lu. */
function page(): {textWithoutAgent(history: ReviewHistory): string; context: vm.Context} {
  const context = vm.createContext({console});
  vm.runInContext(bundle, context);
  return {textWithoutAgent: context.AtelierStudioCore.textWithoutAgent, context};
}
const {textWithoutAgent} = page();

const reader = new Passages();
const passages = (before: string, after: string): ReviewPassage[] =>
  reader.between(before, after).map((passage) => ({ranges: rangesOf(passage), moved: passage.kind === "moved"}));

/** Le texte de départ, puis à tour de rôle ce que l'agent et l'auteur en ont
 * fait ; rend le dernier, sans l'agent. */
function alone(start: string, ...texts: string[]): string {
  const writes: ReviewHistory["writes"][number][] = [];
  for (let k = 0; k < texts.length; k += 2) writes.push({before: k ? texts[k - 1]! : start, after: texts[k]!});
  return textWithoutAgent({since: {base: start, text: start}, writes, live: texts[texts.length - 1]!, passages});
}

const START = "P1 first sentence here. P1 second sentence here.\n\n"
  + "The albedo fell by 12% over the decade.\n\n"
  + "P3 stays as it was.\n";
const REWRITTEN = START.replace("The albedo fell by 12% over the decade.", "Over ten years, the surface became 12% darker.");

const SNOW = "The snow on the upper glacier stays bright until late in July.", ICE = "Bare ice appears early on the smallest glaciers of the range.";
const SOOT = "Soot from distant fires darkens the surface for several weeks.", RAIN = "Rain events in the autumn refreeze within the remaining firn.";
const text = (...paragraphs: string[]): string => `${paragraphs.join("\n\n")}\n`;

test("sans l'auteur, c'est le texte d'avant, au caractère près", () => {
  assert.equal(alone(START, REWRITTEN), START);
  assert.equal(alone(START, START.replace(" P1 second sentence here.", "")), START);
  assert.equal(alone(START, text("A page of its own, all from the agent.")), START);
});

test("ce que l'auteur a écrit après l'agent y est, où que ce soit", () => {
  const cases: [string, string, string][] = [
    ["dans un autre paragraphe",
      REWRITTEN.replace("P3 stays as it was.", "P3 stays as it was. Mine is new here."),
      START.replace("P3 stays as it was.", "P3 stays as it was. Mine is new here.")],
    ["dans le même paragraphe, après",
      REWRITTEN.replace("darker.", "darker. Mine is new here."),
      START.replace("decade.", "decade. Mine is new here.")],
    ["dans le même paragraphe, avant",
      REWRITTEN.replace("Over ten", "Mine is new here. Over ten"),
      START.replace("The albedo", "Mine is new here. The albedo")],
  ];
  for (const [name, live, expected] of cases) assert.equal(alone(START, REWRITTEN, live), expected, name);
});

test("une phrase de l'auteur au milieu d'un paragraphe de l'agent y est seule", () => {
  const added = START.replace("\n\nP3", "\n\nNEW one by agent. NEW two by agent. NEW three by agent.\n\nP3");
  assert.equal(alone(START, added, added.replace("NEW two", "Mine is in the middle. NEW two")),
    START.replace("\n\nP3", "\n\nMine is in the middle.\n\nP3"));
  assert.equal(alone(START, added, added.replace("three by agent.", "three by agent. Mine at the end.")),
    START.replace("\n\nP3", "\n\nMine at the end.\n\nP3"));
});

test("dans une même phrase, le mot de l'agent part et celui de l'auteur reste", () => {
  const after = START.replace("over the decade", "over the last decade");
  assert.equal(alone(START, after, after.replace("fell", "dropped")), START.replace("fell", "dropped"));
  // Une retouche dans une phrase tout entière de l'agent part avec elle.
  assert.equal(alone(START, REWRITTEN, REWRITTEN.replace("the surface", "the bare surface")), START);
  // Récrite tout entière par l'auteur, elle est à lui : il n'y a plus rien à décider.
  const own = REWRITTEN.replace("Over ten years, the surface became 12% darker.", "My own words say that albedo dropped sharply here.");
  assert.equal(alone(START, REWRITTEN, own), own);
});

test("ce que l'agent a récrit ou retiré y revient, les phrases de l'auteur aussi", () => {
  const typed = REWRITTEN.replace("P3 stays as it was.", "P3 stays as it was. Mine was typed before the second pass.");
  const expected = START.replace("P3 stays as it was.", "P3 stays as it was. Mine was typed before the second pass.");
  for (const after of [
    typed.replace("Mine was typed before the second pass.", "The agent has rewritten what the author typed earlier."),
    typed.replace(" Mine was typed before the second pass.", ""),
  ]) assert.equal(alone(START, REWRITTEN, typed, after), expected);
});

test("un paragraphe de l'auteur reste un paragraphe à côté de celui qui revient", () => {
  // L'agent a remplacé le dernier paragraphe, l'auteur a écrit devant le sien.
  const before = text("One stays here.", "The old end of it."), after = text("One stays here.", "The new end of it.");
  assert.equal(alone(before, after, text("One stays here.", "Mine alone.", "The new end of it.")), text("One stays here.", "Mine alone.", "The old end of it."));
  // L'agent a retiré un paragraphe, l'auteur a écrit le sien à la place.
  const removed = text("One stays here.", "Two goes away.", "Three stays."), left = text("One stays here.", "Three stays.");
  assert.equal(alone(removed, left, text("One stays here.", "Mine alone.", "Three stays.")), text("One stays here.", "Mine alone.", "Two goes away.", "Three stays."));
  // L'agent a ajouté la fin du texte, l'auteur a continué après lui.
  assert.equal(alone(text("One stays here."), text("One stays here.", "The agent goes on."), text("One stays here.", "The agent goes on.", "Mine alone.")),
    text("One stays here.", "Mine alone."));
});

test("les blancs de l'auteur ne bougent pas, ceux de l'agent repartent", () => {
  const before = "One is dark.\nTwo is bright.\n\nThree is old.\n", after = before.replace("old", "new");
  const mine = (value: string): string => value.replace("One is dark.\n", "One is dark. Mine is here.\nMine again. ");
  assert.equal(alone(before, after, mine(after)), mine(before));
  // Une ligne garde son retrait là où celle de l'agent s'en va.
  const code = "def melt(t):\n    warm = t > 0\n    return warm\n", busy = code.replace("    return", "    print(t)\n    return");
  assert.equal(alone(code, busy, busy.replace("t > 0", "t > 1")), code.replace("t > 0", "t > 1"));
});

test("une ligne de l'auteur contre n'importe quoi de l'agent est à lui, et seule", () => {
  // Rien n'y sépare les deux : ni point, ni ligne vide.
  const things = [
    "% a note from the agent that goes on for a while", "% a note from the agent\n% that goes on for a while",
    "\\section{Energy balance}", "\\section{Energy \\emph{balance}}\\label{sec:energy}", "\\input{chapters/energy}",
    "A whole line of the agent without any final mark", "The agent wrote this line. Then the agent wrote another one.",
    "\\[ \\alpha = 0.65 + 0.12 \\exp(-t / \\tau) \\]", "$$\n\\alpha = 0.65 + 0.12 \\exp(-t / \\tau)\n$$",
    "\\begin{equation}\n  \\alpha = 0.65 + 0.12 \\exp(-t / \\tau)\n  \\label{eq:decay}\n\\end{equation}",
    "\\begin{itemize}\n  \\item the first of the three reasons\n  \\item the second one, which is longer\n\\end{itemize}",
    "\\begin{tabular}{lrr}\n  Low & 12.4 & 3.1 \\\\\n  High & 45.0 & 1.2 \\\\\n\\end{tabular}",
  ];
  const mine = "Mine is typed right here.", before = text(SNOW, ICE);
  for (const thing of things) for (const close of ["\n", "\n\n"]) {
    const lines = thing.split("\n"), written = (body: string): string => before.replace("\n\n", () => `${close}${body}\n\n`);
    for (let at = 0; at <= lines.length; at += 1) {
      const live = written([...lines.slice(0, at), mine, ...lines.slice(at)].join("\n")), got = alone(before, written(thing), live);
      assert.equal(got.split(mine).length, 2, JSON.stringify([live, got]));
      // Devant ou derrière, rien de l'agent ne reste avec elle, et elle n'est pas
      // avalée par un commentaire.
      if (at % lines.length === 0) assert.equal(got, written(mine), live);
    }
  }
});

test("une légende de l'auteur garde debout la figure de l'agent", () => {
  const figure = (caption: string): string => `\\begin{figure}\n\\centering\n\\includegraphics{map}\n\\caption{${caption}}\n\\end{figure}`;
  const before = text(SNOW, RAIN), after = text(SNOW, figure("The agent shows the darkest glaciers of the range."), RAIN);
  const live = text(SNOW, figure("Mine tells where the smoke of August came from."), RAIN);
  assert.equal(alone(before, after, live), live);
  // Sans rien de lui dedans, elle part tout entière.
  assert.equal(alone(before, after, after.replace("autumn", "fall")), before.replace("autumn", "fall"));
});

test("un paragraphe coupé par l'agent se recoupe, avec le mot corrigé par l'auteur", () => {
  const before = text(`${SNOW} ${ICE}`, RAIN), after = text(SNOW, ICE, RAIN);
  assert.equal(alone(before, after, after.replace("early", "sooner")), text(`${SNOW} ${ICE.replace("early", "sooner")}`, RAIN));
});

test("déplacé par l'agent, il garde les corrections de l'auteur en retrouvant sa place", () => {
  const before = text(SNOW, ICE, SOOT, RAIN), up = text(SOOT, SNOW, ICE, RAIN), soot = SOOT.replace("several", "many");
  const cases: [name: string, after: string, live: string, back: string][] = [
    ["rien", up, up, SOOT],
    ["un mot corrigé", up, up.replace("darkens", "dims"), SOOT.replace("darkens", "dims")],
    ["une phrase à la fin", up, up.replace("weeks.", "weeks. Mine comes last."), `${SOOT} Mine comes last.`],
    ["une phrase au début", up, `Mine comes first. ${up}`, `Mine comes first. ${SOOT}`],
    ["l'agent l'a aussi retouché", up.replace(SOOT, soot), up.replace(SOOT, soot.replace("darkens", "dims")), SOOT.replace("darkens", "dims")],
    ["l'agent y a mis une phrase", up.replace(SOOT, `${SOOT} His own line follows here.`),
      up.replace(SOOT, `${SOOT} Mine is between. His own line follows here.`), `${SOOT} Mine is between.`],
  ];
  for (const [name, after, live, back] of cases) assert.equal(alone(before, after, live), before.replace(SOOT, back), name);
  // Corrigé par l'auteur, puis retouché par une seconde écriture de l'agent.
  const typed = up.replace("darkens", "dims"), again = typed.replace("several", "many");
  assert.equal(alone(before, up, typed, again, again.replace("Soot from", "Black soot from")),
    before.replace(SOOT, SOOT.replace("darkens", "dims").replace("Soot from", "Black soot from")));
});

test("déplacé par l'auteur, il emporte l'ancien texte de ce que l'agent y a retouché", () => {
  const before = text(SNOW, ICE, SOOT, RAIN), soot = SOOT.replace("several", "many");
  assert.equal(alone(before, text(SNOW, ICE, soot, RAIN), text(soot, SNOW, ICE, RAIN)), text(SOOT, SNOW, ICE, RAIN));
});

test("après une décision, on repart d'elle", () => {
  // Le passage récrit est accepté, la suite se lit sur la nouvelle base.
  const after = REWRITTEN.replace("P3 stays as it was.", "P3 was changed by the agent as well.");
  const since = {base: REWRITTEN, text: after};
  assert.equal(textWithoutAgent({since, writes: [], live: after, passages}), REWRITTEN);
  assert.equal(textWithoutAgent({since, writes: [], live: after.replace("P1 first", "Mine first"), passages}), REWRITTEN.replace("P1 first", "Mine first"));
});

test("le chemin suivi au clavier n'y change rien", () => {
  // Lettre à lettre ou d'un coup : une frappe ne laisse pas de trace.
  const live = REWRITTEN.replace("P3 stays as it was.", "P3 stays as it was. Mine is typed slowly.").replace("ten years", "ten long years");
  const at = REWRITTEN.indexOf("P3 stays as it was.") + "P3 stays as it was.".length, own = " Mine is typed slowly.";
  const {textWithoutAgent: read} = page(), history = {since: {base: START, text: START}, writes: [{before: START, after: REWRITTEN}], passages};
  for (let k = 1; k <= own.length; k += 1) read({...history, live: REWRITTEN.slice(0, at) + own.slice(0, k) + REWRITTEN.slice(at)});
  assert.equal(read({...history, live}), alone(START, REWRITTEN, live));
});

test("sans lecture des passages, l'écart se lit mot à mot", () => {
  const live = REWRITTEN.replace("P3 stays", "P3 surely stays");
  assert.equal(textWithoutAgent({since: {base: START, text: START}, writes: [{before: START, after: REWRITTEN}], live}), START.replace("P3 stays", "P3 surely stays"));
});

test("un même historique se réévalue en changeant de fichier de code ou de lecteur de passages", () => {
  const before = "i = 1\nj = 4\n", after = before.replace("1", "2");
  const h = {since: {base: before, text: before}, writes: [{before, after}], live: after.replace("2", "2  # retour")};
  const read = page().textWithoutAgent;
  const prose = read({...h, passages});
  const code = before.replace("1", "1  # retour");
  assert.equal(read({...h, passages, code: true}), code);
  assert.equal(read({...h, passages}), prose);
  let calls = 0;
  const other = (a: string, b: string) => { calls++; return passages(a, b); };
  assert.equal(read({...h, passages: other}), prose);
  assert.ok(calls > 0);
  const once = calls;
  assert.equal(read({...h, passages: other}), prose);
  assert.equal(calls, once);
});

for (const decisions of [false, true]) {
  test(`au hasard, ${decisions ? "avec" : "sans"} décisions en route : le texte de l'auteur revient entier`, () => {
    const lost: string[] = [], other: string[] = [];
    for (let seed = 1; seed <= 600; seed += 1) {
      const story = tell(seed, decisions), wrong = judge(story, textWithoutAgent({...story, passages}));
      if (wrong) (wrong.lost ? lost : other).push(`histoire ${seed}, ${wrong.what} :\n  ${story.path.join("\n  ")}`);
    }
    // Deux auteurs dans une même phrase, un paragraphe repris et déplacé : il
    // reste des histoires qu'on peut lire de deux façons.
    assert.ok(lost.length <= 5, `${lost.length} histoires sur 600\n${lost.slice(0, 3).join("\n")}`);
    assert.ok(other.length <= 48, `${other.length} histoires sur 600\n${other.slice(0, 3).join("\n")}`);
  });
}

/** Un fichier de code : la phrase y est une ligne. */
const script = (start: string, agent: string, live: string): string => textWithoutAgent({since: {base: start, text: start}, writes: [{before: start, after: agent}], live, code: true});

test("dans un fichier de code, chaque ligne va à qui l'a écrite, avec son retrait", () => {
  const start = 'def melt(value):\n    """Melt of the day."""\n    rate = 2\n    return value * rate\n';
  const agent = start.replace("rate = 2", "rate = 2.5\n    rate += drift");
  const cases: [string, string, string][] = [
    ["une ligne neuve entre deux lignes de l'agent", agent.replace("2.5\n", "2.5\n    check(value)\n"), start.replace("rate = 2\n", "rate = 2\n    check(value)\n")],
    ["un mot sur la ligne qu'il a retouchée", agent.replace("2.5\n", "2.5  # per day\n"), start.replace("rate = 2\n", "rate = 2  # per day\n")],
    ["un mot sur la ligne qu'il a ajoutée : elle part avec lui", agent.replace("+= drift", "+= drift  # mine"), start],
    ["une ligne coupée en deux", agent.replace("value * rate", "(\n        value * rate)"), start.replace("value * rate", "(\n        value * rate)")],
    ["une ligne à la fin, sans saut de ligne", `${agent}print(melt(3))`, `${start}print(melt(3))`],
  ];
  for (const [what, live, expected] of cases) assert.equal(script(start, agent, live), expected, what);
  // La dernière ligne n'avait pas de saut de ligne : rien ne se colle à elle.
  assert.equal(script("a = 1\nb = 2", "a = 1\nshow(a)\n", "a = 1\nshow(a)\nd = 4\n"), "a = 1\nb = 2\nd = 4\n");
  // L'agent a remplacé deux lignes, l'auteur retire la nouvelle : les deux
  // anciennes restent à décider.
  assert.equal(script("a = 1\n\nb = 2\nc = 3\n", 'a = 1\n\n"""Sum of the parts."""\n', "a = 1\n\n"), "a = 1\n\nb = 2\nc = 3\n");
});

test("une histoire à deux dans du code, au hasard : aucune ligne perdue, aucune en trop", () => {
  for (let seed = 1; seed <= 600; seed += 1) {
    const story = tellCode(seed), rows = textWithoutAgent({...story, code: true}).split("\n").filter((row) => row);
    assert.deepEqual([...rows].sort(), [...story.expected].sort(), `histoire ${seed}`);
    const others = (list: string[]): string[] => list.filter((row) => !story.mine.has(row));
    assert.deepEqual(others(rows), others(story.expected), `histoire ${seed} : ordre`);
  }
});

/** Une thèse d'un seul fichier : le même texte, avec les retouches de l'agent. */
const thesis = (count: number, agent: (k: number) => boolean): string => text(...Array.from({length: count}, (_, k) => Array.from({length: 6}, (_, j) =>
  `Sentence ${j} of paragraph ${k} ${agent(k) && j === 2 ? "now tells" : "describes"} the glacier albedo in season ${(k * 7 + j) % 23}.`).join(" ")));

test("une thèse d'un seul fichier se lit sans geler l'éditeur, et la frappe ne relit rien", () => {
  const before = thesis(1400, () => false), after = thesis(1400, (k) => k % 5 === 0);
  const {textWithoutAgent: read, context} = page();
  // Ce que la page lit en mots, d'une frappe à l'autre.
  const letters = vm.runInContext(`(() => { const real = String.prototype.match; let seen = 0;
    String.prototype.match = function (by) { seen += this.length; return real.call(this, by); };
    return () => seen; })()`, context) as () => number;
  const history = {since: {base: before, text: before}, writes: [{before, after}], passages};
  const started = performance.now();
  assert.equal(read({...history, live: after}), before);
  const whole = letters(), at = after.indexOf("Sentence 0 of paragraph 1201"), own = "Mine is new here. ";
  for (let k = 1; k <= own.length; k += 1) {
    const from = letters(), typed = own.slice(0, k);
    assert.equal(read({...history, live: after.slice(0, at) + typed + after.slice(at)}), before.replace("Sentence 0 of paragraph 1201", `${typed}Sentence 0 of paragraph 1201`));
    if (k > 1) assert.ok(letters() - from < Math.max(whole, before.length) / 20, `lettre ${k} : ${letters() - from} lettres relues sur ${whole}`);
  }
  assert.ok(performance.now() - started < 5000, `${Math.round(performance.now() - started)} ms`);
});

test("une longue séance se relit en une fois, sans traîner", () => {
  // Trente écritures de l'agent, l'auteur entre chacune : tout le journal est relu.
  let live = thesis(120, () => false), expected = live;
  const since = {base: live, text: live}, writes: ReviewHistory["writes"][number][] = [];
  for (let k = 0; k < 30; k += 1) {
    const mine = `Sentence 0 of paragraph ${k * 4 + 1} `, before = live;
    live = live.replace(`Sentence 2 of paragraph ${k * 4} describes`, `Sentence 2 of paragraph ${k * 4} now tells`);
    writes.push({before, after: live});
    live = live.replace(mine, `Mine is typed here. ${mine}`);
    expected = expected.replace(mine, `Mine is typed here. ${mine}`);
  }
  const started = performance.now();
  assert.equal(page().textWithoutAgent({since, writes, live, passages}), expected);
  assert.ok(performance.now() - started < 5000, `${Math.round(performance.now() - started)} ms`);
});

test("reprendre une séance plus courte ou remanier son milieu conserve les mots de l'auteur", () => {
  const before = text(...Array.from({length: 25}, (_, n) => `Phrase initiale du passage ${n}.`));
  const since = {base: before, text: before}, writes: ReviewHistory["writes"][number][] = [];
  let live = before;
  for (let k = 0; k < 22; k++) {
    const after = live.replace(`initiale du passage ${k}.`, `revue du passage ${k}.`);
    writes.push({before: live, after});
    live = after;
  }
  const read = page().textWithoutAgent;
  for (const size of [22, 17, 10, 22, 8, 0, 22]) {
    const start = writes.slice(0, size);
    const current = (start.at(-1)?.after ?? before) + "\nTexte de l'auteur.\n";
    assert.equal(read({since, writes: start, live: current, passages}), before + "\nTexte de l'auteur.\n");
  }
  const changed = writes.map((entry, i) => i === 4 ? {...entry, before: "Titre de l'auteur.\n\n" + entry.before} : entry);
  const revision = {since, writes: changed, live, passages};
  const expected = page().textWithoutAgent(revision);
  assert.match(expected, /Titre de l'auteur/);
  assert.equal(read(revision), expected);
  assert.equal(read({since, writes, live, passages}), before);
});

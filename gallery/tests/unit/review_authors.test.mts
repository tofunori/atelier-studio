// Refuser ne défait que l'agent (2026-12-23) : « Tout refuser » remettait le
// texte d'avant son passage et effaçait du même coup ce que l'auteur avait
// écrit depuis, sur l'écran et sur le disque. Ici : qui a écrit quoi dans une
// revue cumulée, sur des cas lisibles puis sur des histoires au hasard.
import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";

type Range = {fromA: number; toA: number; fromB: number; toB: number};
type History = {
  writes: {before: string; after: string}[];
  decided?: {after: number; base: string; text: string}[];
  base: string;
  live: string;
};
type Refusal = {text: string; base: string; agent: boolean; kept: boolean};

const bundle = await readFile(new URL("../../assets/studio_core.bundle.js", import.meta.url), "utf8");
const context = vm.createContext({console});
vm.runInContext(bundle, context);
const readReview: (history: History) => {agentLeft(): boolean; refuse(range?: Range): Refusal} =
  context.AtelierStudioCore.readReview;

const START = "P1 first sentence here. P1 second sentence here.\n\n"
  + "The albedo fell by 12% over the decade.\n\n"
  + "P3 stays as it was.\n";
const REWRITTEN = START.replace("The albedo fell by 12% over the decade.", "Over ten years, the surface became 12% darker.");

/** Un seul passage de l'agent, puis le texte vivant. */
function once(before: string, after: string, live = after) {
  return readReview({writes: [{before, after}], base: before, live});
}

test("sans l'auteur, tout refuser rend le texte d'avant au caractère près", () => {
  const review = once(START, REWRITTEN);
  assert.equal(review.agentLeft(), true);
  const out = review.refuse();
  assert.equal(out.text, START);
  assert.equal(out.base, START);
  assert.equal(out.agent, true);
  assert.equal(out.kept, false);
});

test("ce que l'auteur a écrit après l'agent reste, où que ce soit", () => {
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
  for (const [name, live, expected] of cases) {
    const out = once(START, REWRITTEN, live).refuse();
    assert.equal(out.text, expected, name);
    assert.equal(out.kept, true, name);
  }
});

test("une phrase de l'auteur au milieu d'un paragraphe de l'agent reste seule", () => {
  const added = START.replace("\n\nP3", "\n\nNEW one by agent. NEW two by agent. NEW three by agent.\n\nP3");
  const middle = once(START, added, added.replace("NEW two", "Mine is in the middle. NEW two")).refuse();
  assert.equal(middle.text, START.replace("\n\nP3", "\n\nMine is in the middle.\n\nP3"));
  const end = once(START, added, added.replace("three by agent.", "three by agent. Mine at the end.")).refuse();
  assert.equal(end.text, START.replace("\n\nP3", "\n\nMine at the end.\n\nP3"));
});

test("dans une même phrase, le mot de l'agent part et celui de l'auteur reste", () => {
  const after = START.replace("over the decade", "over the last decade");
  assert.equal(once(START, after, after.replace("fell", "dropped")).refuse().text, START.replace("fell", "dropped"));
  // Une retouche dans une phrase tout entière de l'agent part avec elle.
  assert.equal(once(START, REWRITTEN, REWRITTEN.replace("the surface", "the bare surface")).refuse().text, START);
});

test("ce que l'agent a réécrit ou supprimé revient, y compris les phrases de l'auteur", () => {
  const typed = REWRITTEN.replace("P3 stays as it was.", "P3 stays as it was. Mine was typed before the second pass.");
  const expected = START.replace("P3 stays as it was.", "P3 stays as it was. Mine was typed before the second pass.");
  for (const after of [
    typed.replace("Mine was typed before the second pass.", "The agent has rewritten what the author typed earlier."),
    typed.replace(" Mine was typed before the second pass.", ""),
  ]) {
    const review = readReview({writes: [{before: START, after: REWRITTEN}, {before: typed, after}], base: START, live: after});
    assert.equal(review.refuse().text, expected);
  }
  const removed = START.replace(" P1 second sentence here.", "");
  assert.equal(once(START, removed).refuse().text, START);
});

test("un passage que l'auteur a entièrement repris à son compte n'est plus à décider", () => {
  const own = REWRITTEN.replace("Over ten years, the surface became 12% darker.", "My own words say that albedo dropped sharply here.");
  const review = once(START, REWRITTEN, own);
  assert.equal(review.agentLeft(), false);
  assert.equal(review.refuse().text, own);
  // Remis à la main comme avant : pareil.
  assert.equal(once(START, START.replace(" P1 second sentence here.", ""), START).agentLeft(), false);
});

test("refuser un seul passage laisse l'autre passage de l'agent et le texte de l'auteur", () => {
  const after = REWRITTEN.replace("P3 stays as it was.", "P3 was changed by the agent as well.");
  const live = after.replace("darker.", "darker. Mine is new here.");
  const line = "Over ten years, the surface became 12% darker. Mine is new here.\n";
  const old = "The albedo fell by 12% over the decade.\n";
  const range = {
    fromA: START.indexOf(old), toA: START.indexOf(old) + old.length,
    fromB: live.indexOf(line), toB: live.indexOf(line) + line.length,
  };
  const out = once(START, after, live).refuse(range);
  const text = live.replace(line, "The albedo fell by 12% over the decade. Mine is new here.\n");
  assert.equal(out.text, text);
  assert.equal(out.kept, true);
  assert.equal(out.base, START.replace(old, "The albedo fell by 12% over the decade. Mine is new here.\n"));
  // La décision prise, il reste le second passage ; le refuser aussi rend tout.
  const next = readReview({writes: [{before: START, after}], decided: [{after: 0, base: out.base, text: out.text}], base: out.base, live: out.text});
  assert.equal(next.agentLeft(), true);
  assert.equal(next.refuse().text, START.replace("decade.", "decade. Mine is new here."));
});

test("un paragraphe de l'auteur reste un paragraphe à côté de celui qui revient", () => {
  const refuseIn = (before: string, after: string, live: string, gone: string, came: string): string => {
    const fromA = before.indexOf(gone), fromB = live.indexOf(came);
    return once(before, after, live).refuse({fromA, toA: fromA + gone.length, fromB, toB: fromB + came.length}).text;
  };
  // L'agent a remplacé le dernier paragraphe, l'auteur a écrit devant le sien.
  const before = "One stays here.\n\nThe old end of it.\n", after = "One stays here.\n\nThe new end of it.\n";
  assert.equal(refuseIn(before, after, "One stays here.\n\nMine alone.\n\nThe new end of it.\n", "The old end of it.\n", "Mine alone.\n\nThe new end of it.\n"),
    "One stays here.\n\nMine alone.\n\nThe old end of it.\n");
  // L'agent a retiré un paragraphe, l'auteur a écrit le sien à la place : l'un
  // après l'autre, jamais l'un dans l'autre.
  const removed = "One stays here.\n\nTwo goes away.\n\nThree stays.\n", left = "One stays here.\n\nThree stays.\n";
  assert.equal(refuseIn(removed, left, "One stays here.\n\nMine alone.\n\nThree stays.\n", "Two goes away.\n", "Mine alone.\n"),
    "One stays here.\n\nMine alone.\n\nTwo goes away.\n\nThree stays.\n");
  // L'agent a ajouté la fin du texte, l'auteur a continué après lui.
  const added = "One stays here.\n\nThe agent goes on.\n", tail = "\nThe agent goes on.\n\nMine alone.\n";
  assert.equal(refuseIn("One stays here.\n", added, `One stays here.\n${tail}`, "", tail), "One stays here.\n\nMine alone.\n");
});

test("là où l'agent n'a rien fait, les blancs de l'auteur ne bougent pas", () => {
  const before = "One is dark.\nTwo is bright.\n\nThree is old.\n", after = before.replace("old", "new");
  const mine = (text: string): string => text.replace("One is dark.\n", "One is dark. Mine is here.\nMine again. ");
  assert.equal(once(before, after, mine(after)).refuse().text, mine(before));
});

test("un passage accepté en route ne revient pas quand on refuse le reste", () => {
  const after = REWRITTEN.replace("P3 stays as it was.", "P3 was changed by the agent as well.");
  const base = START.replace("The albedo fell by 12% over the decade.", "Over ten years, the surface became 12% darker.");
  const review = readReview({writes: [{before: START, after}], decided: [{after: 0, base, text: after}], base, live: after});
  assert.equal(review.refuse().text, base);
});

// --- Histoires au hasard ---------------------------------------------------
// L'agent et l'auteur ajoutent, suppriment, réécrivent et retouchent des
// phrases à tour de rôle ; un modèle tient à part ce que l'auteur aurait sans
// l'agent. Une phrase de l'agent retirée et une autre ajoutée au même endroit
// ne se distinguent pas d'une phrase réécrite : le modèle les compte ainsi.

type Words = string[];
/** Une phrase : dans la base de la revue, dans le texte vivant, et ce qu'elle
 * serait si l'agent n'était jamais passé. */
type Slot = {base: Words | null; live: Words | null; mine: Words | null};

const VOCABULARY = "the of a ice snow albedo glacier melt season year mean over and with low high model grid value surface".split(" ");
const spell = (words: Words): string => words.join(" ") + ".";
const same = (a: Words | null, b: Words | null): boolean => a === b || (!!a && !!b && a.join(" ") === b.join(" "));
const sentences = (text: string): string[] => text.split(/(?<=\.)\s+/).map((part) => part.trim()).filter(Boolean).sort();

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Joue une histoire ; rend ce qui cloche, ou null. */
function play(seed: number, decisions: boolean): string | null {
  const next = random(seed);
  const count = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const known = new Set(VOCABULARY), old = new Set<string>(), optional = new Set<string>();
  let serial = 0;
  const mint = (tag: string): string => { const word = `${tag}${serial += 1}`; known.add(word); return word; };
  const words = (tag: string, length = count(4, 9)): Words => {
    const list = Array.from({length}, () => pick(VOCABULARY));
    list[count(0, length - 1)] = mint(tag);
    return list;
  };
  const paragraphs: Slot[][] = Array.from({length: count(2, 5)}, () =>
    Array.from({length: count(1, 4)}, () => { const list = words("b"); return {base: list, live: list, mine: list}; }));
  const render = (key: keyof Slot) => {
    const parts: string[] = [], spans: ([number, number] | null)[] = [];
    let at = 0;
    for (const paragraph of paragraphs) {
      const text = paragraph.map((slot) => slot[key]).filter((list) => list !== null).map(spell).join(" ");
      spans.push(text ? [at, at + text.length + 1] : null);
      if (text) { parts.push(text); at += text.length + 2; }
    }
    return {text: parts.length ? parts.join("\n\n") + "\n" : "", spans};
  };

  const edit = (agent: boolean): void => {
    const tag = agent ? "a" : "u", at = count(0, paragraphs.length - 1), paragraph = paragraphs[at] as Slot[];
    const act = pick(["insert", "insert", "delete", "rewrite", "word", "word", "paragraph"]);
    const fresh = (): Slot => { const list = words(tag); return {base: null, live: list, mine: agent ? null : list}; };
    const alive = paragraph.filter((slot) => slot.live);
    if (act === "insert") paragraph.splice(count(0, paragraph.length), 0, fresh());
    else if (act === "paragraph") paragraphs.splice(count(0, paragraphs.length), 0, [fresh()]);
    else if (!alive.length) return;
    else {
      const slot = pick(alive), untouched = same(slot.live, slot.mine);
      if (act === "delete") {
        if (paragraphs.flat().filter((other) => other.live).length < 3 || (!agent && !untouched)) return;
        slot.live = null;
        if (!agent) slot.mine = null;
      } else if (act === "rewrite") {
        // L'auteur récrit une phrase de l'agent : les phrases que l'agent a
        // retirées tout près peuvent revenir ou non.
        if (!agent && !untouched) for (const other of paragraphs.slice(Math.max(0, at - 1), at + 2).flat()) if (!other.live && other.mine) optional.add(spell(other.mine));
        slot.live = words(tag, count(6, 9));
        if (!agent) slot.mine = slot.live;
      } else {
        if (!untouched) return;
        const list = [...slot.live as Words];
        list[count(0, list.length - 1)] = mint(tag);
        slot.live = list;
        if (!agent) slot.mine = list;
      }
    }
    for (const slot of paragraphs.flat()) if (slot.mine) old.add(spell(slot.mine));
    for (const list of paragraphs) {
      for (let k = 0; k + 1 < list.length; k += 1) {
        const [first, second] = [list[k] as Slot, list[k + 1] as Slot];
        const gone = (slot: Slot): boolean => !slot.live && !!slot.mine;
        const born = (slot: Slot): boolean => !slot.base && !slot.mine && !!slot.live;
        if (gone(first) && born(second)) { first.live = second.live; list.splice(k + 1, 1); }
        else if (born(first) && gone(second)) { second.live = first.live; list.splice(k, 1); }
      }
    }
  };

  const writes: History["writes"] = [], decided: NonNullable<History["decided"]> = [];
  let base = render("live").text;
  for (const slot of paragraphs.flat()) old.add(spell(slot.mine as Words));
  const decide = (): string | null => {
    if (next() < 0.5) edit(false);
    const live = render("live"), start = render("base");
    const open = paragraphs.map((_, index) => index)
      .filter((index) => (paragraphs[index] as Slot[]).some((slot) => !same(slot.base, slot.live)));
    if (!open.length) return null;
    const index = pick(open), paragraph = paragraphs[index] as Slot[];
    const span = (side: typeof live, other: typeof live): [number, number] => {
      const spot = (side.spans.slice(index + 1).find(Boolean) ?? [side.text.length])[0] as number;
      const [from, to] = side.spans[index] ?? [spot, spot];
      return other.spans[index] === null && side.text[to] === "\n" ? [from, to + 1] : [from, to];
    };
    if (next() < 0.5) for (const slot of paragraph) slot.base = slot.mine = slot.live;
    else {
      const [fromA, toA] = span(start, live), [fromB, toB] = span(live, start);
      const out = readReview({writes, decided, base, live: live.text}).refuse({fromA, toA, fromB, toB});
      for (const slot of paragraph) {
        if (out.agent) slot.live = slot.mine; else slot.mine = slot.live = slot.base;
        slot.base = slot.mine;
      }
      const expected = render("live").text;
      if (out.agent && sentences(out.text).join("|") !== sentences(expected).join("|")) return `refus d'un passage\n  eu ${out.text}\n  dû ${expected}`;
    }
    base = render("base").text;
    decided.push({after: writes.length - 1, base, text: render("live").text});
    return null;
  };

  for (let turn = count(1, 4); turn > 0; turn -= 1) {
    if (writes.length) for (let k = count(0, 2); k > 0; k -= 1) edit(false);
    const before = render("live").text;
    for (let k = count(1, 3); k > 0; k -= 1) edit(true);
    const after = render("live").text;
    if (after === before) continue;
    writes.push({before, after});
    if (decisions && next() < 0.4) { const wrong = decide(); if (wrong) return wrong; }
  }
  if (!writes.length) return null;
  for (let k = count(0, 3); k > 0; k -= 1) edit(false);

  const live = render("live").text, expected = render("mine").text;
  const text = readReview({writes, decided, base, live}).refuse().text;
  const glued = (text.match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => !known.has(word));
  if (glued.length) return `mots soudés : ${glued.join(", ")}\n  dans ${text}`;
  // Une ancienne phrase rendue en trop ne perd rien.
  const missing = sentences(expected), extra: string[] = [];
  for (const sentence of sentences(text)) {
    const found = missing.indexOf(sentence);
    if (found >= 0) missing.splice(found, 1); else extra.push(sentence);
  }
  return missing.every((sentence) => optional.has(sentence)) && extra.every((sentence) => old.has(sentence))
    ? null : `tout refuser\n  eu ${text}\n  dû ${expected}`;
}

for (const decisions of [false, true]) {
  test(`au hasard, ${decisions ? "avec" : "sans"} décisions en route : le texte de l'auteur revient entier`, () => {
    const wrong: string[] = [];
    for (let seed = 1; seed <= 1200; seed += 1) {
      const problem = play(seed, decisions);
      if (problem) wrong.push(`histoire ${seed} : ${problem}`);
    }
    // Quelques histoires restent ambiguës (deux auteurs dans une même phrase).
    assert.ok(wrong.length <= 12, `${wrong.length} histoires sur 1200\n${wrong.slice(0, 3).join("\n")}`);
  });
}

test("une thèse d'un seul fichier se lit sans geler l'éditeur", () => {
  const paragraph = (k: number): string => Array.from({length: 6}, (_, j) =>
    `Sentence ${j} of paragraph ${k} describes the glacier albedo in season ${(k * 7 + j) % 23} with some detail.`).join(" ");
  const before = Array.from({length: 1400}, (_, k) => paragraph(k)).join("\n\n") + "\n";
  const after = before.replace("Sentence 2 of paragraph 40 describes", "Here the agent describes")
    .replace("Sentence 3 of paragraph 900 describes", "There the agent describes");
  const live = after.replace("Sentence 0 of paragraph 1200", "Mine is new here. Sentence 0 of paragraph 1200");
  const started = performance.now();
  const out = once(before, after, live).refuse();
  assert.equal(out.text, before.replace("Sentence 0 of paragraph 1200", "Mine is new here. Sentence 0 of paragraph 1200"));
  assert.ok(performance.now() - started < 3000, `${Math.round(performance.now() - started)} ms`);
});

test("de décision en décision, l'histoire ne se relit que là où elle change", () => {
  const paragraph = (k: number, agent = false): string => Array.from({length: 4}, (_, j) =>
    `Sentence ${j} of paragraph ${k} ${agent && j === 2 ? "now tells" : "describes"} the glacier albedo in season ${(k * 7 + j) % 23}.`).join(" ");
  const COUNT = 600, changed = (k: number): boolean => k % 3 === 0;
  const before = Array.from({length: COUNT}, (_, k) => paragraph(k)).join("\n\n") + "\n";
  const after = Array.from({length: COUNT}, (_, k) => paragraph(k, changed(k))).join("\n\n") + "\n";
  // Une page neuve n'a encore rien lu ; celle-ci se souvient.
  const page = (): {read: typeof readReview; letters: () => number} => {
    const own = vm.createContext({console});
    vm.runInContext(bundle, own);
    const letters = vm.runInContext(`(() => { const real = String.prototype.match; let seen = 0;
      String.prototype.match = function (by) { seen += this.length; return real.call(this, by); };
      return () => seen; })()`, own) as () => number;
    return {read: own.AtelierStudioCore.readReview, letters};
  };
  const here = page(), writes = [{before, after}], decided: NonNullable<History["decided"]> = [];
  let base = before, live = after;
  here.read({writes, base, live}).refuse();
  const whole = here.letters();
  for (const [k, accept] of [[90, true], [300, false], [3, true], [597, false], [303, true]] as const) {
    const from = here.letters();
    if (accept) base = base.replace(paragraph(k), paragraph(k, true));
    else live = live.replace(paragraph(k, true), paragraph(k));
    decided.splice(0, 1, {after: 0, base, text: live});
    const history = {writes, decided, base, live}, review = here.read(history);
    assert.equal(review.agentLeft(), true);
    const read = here.letters() - from;
    assert.ok(read < whole / 10, `${read} lettres relues sur ${whole}`);
    assert.deepEqual({...review.refuse()}, {...page().read(history).refuse()}, `paragraphe ${k}`);
  }
});

// La revue d'un .tex, comme on la tranche à l'écran : ce que serait le texte sans
// l'agent (`textWithoutAgent`), ses écarts avec le texte vivant (`Passages`), et
// ce que laisse chaque décision (`compose`).
import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import {Passages, compose, rangesOf, type Passage} from "../../src/browser/cm6/passages.ts";
import type {ReviewHistory, ReviewPassage} from "../../src/studio/core/review_authors.ts";
import {tell} from "./review_stories.mts";

const context = vm.createContext({console});
vm.runInContext(await readFile(new URL("../../assets/studio_core.bundle.js", import.meta.url), "utf8"), context);
const textWithoutAgent: (history: ReviewHistory) => string = context.AtelierStudioCore.textWithoutAgent;

const reader = new Passages();
const passages = (before: string, after: string): ReviewPassage[] =>
  reader.between(before, after).map((passage) => ({ranges: rangesOf(passage), moved: passage.kind === "moved"}));

class Review {
  private since: ReviewHistory["since"];
  private writes: ReviewHistory["writes"];
  text: string;

  constructor(since: ReviewHistory["since"], writes: ReviewHistory["writes"], text: string) {
    this.since = since; this.writes = writes; this.text = text;
  }

  /** Ce que rend « Tout refuser ». */
  get base(): string { return textWithoutAgent({since: this.since, writes: this.writes, live: this.text, passages}); }
  get left(): readonly Passage[] { return reader.between(this.base, this.text); }
  get kinds(): string[] { return this.left.map(({kind}) => kind); }

  private decide({parts}: Passage, keep: boolean): void {
    const {base, text} = this, out = compose(parts, keep, base, text);
    this.since = keep ? {base: out, text} : {base, text: out};
    this.writes = [];
    this.text = this.since.text;
  }
  refuse(passage: Passage): void { this.decide(passage, false); }
  accept(passage: Passage): void { this.decide(passage, true); }

  /** L'agent écrit de nouveau. */
  rewrite(after: string): void { this.writes = [...this.writes, {before: this.text, after}]; this.text = after; }
}
/** Une écriture de l'agent, puis ce que l'auteur en a fait. */
const once = (before: string, after: string, live = after): Review => new Review({base: before, text: before}, [{before, after}], live);

const figure = (name: string): string => `\\begin{figure}[t]\n  \\centering\n  \\includegraphics{${name}}\n  \\caption{The ${name} map.}\n\\end{figure}\n`;
const SNOW = "The snow on the upper glacier stays bright until late in July.", ICE = "Bare ice appears early on the smallest glaciers of the range.";
const SOOT = "Soot from distant fires darkens the surface for several weeks.", RAIN = "Rain events in the autumn refreeze within the remaining firn.";
const text = (...paragraphs: string[]): string => `${paragraphs.join("\n\n")}\n`;

test("une figure ajoutée ou retirée devant une autre se montre entière", () => {
  const one = `Snow is bright.\n\n${figure("albedo")}\nIce is dark.\n`, two = `Snow is bright.\n\n${figure("smoke")}\n${figure("albedo")}\nIce is dark.\n`;
  for (const [base, live, kind] of [[one, two, "added"], [two, one, "removed"]] as const) {
    const [only, ...others] = once(base, live).left;
    assert.ok(only && !others.length);
    assert.deepEqual([only.kind, (base.slice(only.fromA, only.toA) + live.slice(only.fromB, only.toB)).trim()], [kind, figure("smoke").trim()]);
  }
});

test("ce que l'auteur tape pendant la revue n'est pas un passage", () => {
  const after = text(SNOW.replace("bright", "white"), ICE, RAIN), typed = "Mine is a whole new paragraph of the review.";
  // Un mot, une phrase, un paragraphe ; et un paragraphe coupé.
  for (const live of [after.replace("range.", "range. Mine is here."), text(SNOW.replace("bright", "white"), typed, ICE, RAIN), after.replace("autumn", "fall"), after.replace("early on", "early\n\non")]) {
    const review = once(text(SNOW, ICE, RAIN), after, live);
    assert.deepEqual(review.kinds, ["changed"], live);
    review.refuse(review.left[0]!);
    assert.equal(review.text, live.replace("white", "bright"));
    assert.deepEqual(review.kinds, []);
  }
  // Dans le passage même : son mot reste, celui de l'agent part.
  const review = once(text(SNOW, ICE), text(SNOW.replace("bright", "white"), ICE), text(SNOW.replace("bright", "white").replace("July", "August"), ICE));
  assert.deepEqual(review.kinds, ["changed"]);
  review.refuse(review.left[0]!);
  assert.equal(review.text, text(SNOW.replace("July", "August"), ICE));
});

test("ce que l'auteur a remis comme avant n'est plus à décider", () => {
  const before = text(SNOW, ICE), after = text(SNOW.replace("bright", "white"), ICE.replace("early", "sooner"));
  assert.deepEqual(once(before, after, after.replace("white", "bright")).kinds, ["changed"]);
  assert.deepEqual(once(before, after, before).kinds, []);
});

test("un paragraphe retiré ne se mêle pas au voisin retouché", () => {
  const review = once(text(SNOW, ICE, SOOT, RAIN), text(SNOW, ICE.replace("early", "sooner"), RAIN));
  assert.deepEqual(review.kinds, ["changed", "removed"]);
  review.refuse(review.left[1]!);
  assert.equal(review.text, text(SNOW, ICE.replace("early", "sooner"), SOOT, RAIN));
});

test("un paragraphe coupé en deux, ou deux réunis, se décident", () => {
  const together = `${SNOW}\n${ICE}\n`, apart = `${SNOW}\n\n${ICE}\n`;
  for (const [base, live, kind] of [[together, apart, "split"], [apart, together, "joined"]] as const) {
    const review = once(base, live);
    assert.deepEqual(review.kinds, [kind]);
    review.refuse(review.left[0]!);
    assert.equal(review.text, base);
  }
});

test("refuser un paragraphe déplacé le remet à sa place, avec ce que l'auteur y a écrit", () => {
  const before = text(SNOW, ICE, SOOT, RAIN), up = text(SOOT, SNOW, ICE, RAIN), soot = SOOT.replace("several", "many");
  const cases: Array<[name: string, after: string, live: string, back: string]> = [
    ["rien", up, up, SOOT],
    ["un mot corrigé", up, up.replace("darkens", "dims"), SOOT.replace("darkens", "dims")],
    ["une phrase à la fin", up, up.replace("weeks.", "weeks. Mine comes last."), `${SOOT} Mine comes last.`],
    ["une phrase au début", up, `Mine comes first. ${up}`, `Mine comes first. ${SOOT}`],
    ["l'agent l'a aussi retouché", up.replace(SOOT, soot), up.replace(SOOT, soot.replace("darkens", "dims")), SOOT.replace("darkens", "dims")],
    ["l'agent y a mis une phrase", up.replace(SOOT, `${SOOT} His own line follows here.`), up.replace(SOOT, `${SOOT} Mine is between. His own line follows here.`), `${SOOT} Mine is between.`],
  ];
  for (const [name, after, live, back] of cases) {
    const review = once(before, after, live), moved = review.left.find(({kind}) => kind === "moved");
    assert.ok(moved, name);
    assert.equal(review.base, before.replace(SOOT, back), `tout refuser : ${name}`);
    review.refuse(moved);
    assert.equal(review.text, before.replace(SOOT, back), name);
    assert.deepEqual(review.kinds, [], name);
  }
});

test("déplacé par une écriture, corrigé par l'auteur, retouché par la suivante", () => {
  const mine = (paragraph: string): string => paragraph.replace("darkens", "dims").replace("Soot from", "Black soot from");
  const review = once(text(SNOW, ICE, SOOT, RAIN), text(SOOT, SNOW, ICE, RAIN));
  review.text = review.text.replace("darkens", "dims");
  review.rewrite(review.text.replace("several", "many"));
  review.text = review.text.replace("Soot from", "Black soot from");
  assert.deepEqual(review.kinds, ["moved"]);
  assert.equal(review.base, text(SNOW, ICE, mine(SOOT), RAIN));
  review.refuse(review.left[0]!);
  assert.equal(review.text, text(SNOW, ICE, mine(SOOT), RAIN));
});

test("refuser un déplacement ne touche pas aux autres passages, ni à ce que l'auteur a écrit ailleurs", () => {
  const before = text(SNOW, ICE, SOOT, RAIN), after = text(SOOT, SNOW.replace("bright", "white"), ICE, RAIN);
  const review = once(before, after, after.replace("darkens", "dims").replace("autumn", "fall"));
  assert.deepEqual(review.kinds, ["moved", "changed"]);
  review.refuse(review.left[0]!);
  assert.equal(review.text, text(SNOW.replace("bright", "white"), ICE, SOOT.replace("darkens", "dims"), RAIN.replace("autumn", "fall")));
  assert.deepEqual(review.kinds, ["changed"]);
  assert.equal(review.base, text(SNOW, ICE, SOOT.replace("darkens", "dims"), RAIN.replace("autumn", "fall")));
});

test("un passage accepté ne revient pas, même refusé avec le reste", () => {
  const review = once(text(SNOW, ICE, RAIN), text(SNOW.replace("bright", "white"), ICE.replace("early", "sooner"), RAIN));
  review.accept(review.left[0]!);
  assert.deepEqual(review.kinds, ["changed"]);
  assert.equal(review.base, text(SNOW.replace("bright", "white"), ICE, RAIN));
  // L'agent revient sur la phrase acceptée : c'est elle, l'ancien texte.
  review.rewrite(review.text.replace("white", "clean"));
  assert.deepEqual(review.kinds, ["changed", "changed"]);
  assert.equal(review.base, text(SNOW.replace("bright", "white"), ICE, RAIN));
});

function chance(start: number): (n: number) => number {
  let state = start;
  return (n) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return Math.floor(state / 4294967296 * n); };
}

test("au hasard : chaque décision enlève un passage, et « Refuser » jusqu'au bout rend « Tout refuser »", () => {
  const roll = chance(5);
  for (let seed = 0; seed < 250; seed += 1) {
    const {since, writes, live} = tell(seed, false), review = new Review(since, writes, live), all = review.base;
    for (let left = review.left.length; left; left -= 1) {
      review.refuse(review.left[roll(left)]!);
      assert.equal(review.base, all, `histoire ${seed}`);
      assert.equal(review.left.length, left - 1, JSON.stringify([seed, all, review.text]));
    }
    assert.equal(review.text, all, `histoire ${seed}`);
  }
});

test("au hasard : accepter ou refuser dans n'importe quel ordre laisse les autres passages, et finit", () => {
  const roll = chance(9);
  for (let seed = 1000; seed < 1250; seed += 1) {
    const {since, writes, live} = tell(seed, false), review = new Review(since, writes, live);
    for (let left = review.left.length; left; left -= 1) {
      const at = roll(left), others = review.kinds.filter((_, rank) => rank !== at);
      if (roll(2)) review.accept(review.left[at]!); else review.refuse(review.left[at]!);
      assert.deepEqual(review.kinds, others, JSON.stringify([seed, review.base, review.text]));
    }
    assert.equal(review.text, review.base, `histoire ${seed}`);
  }
});

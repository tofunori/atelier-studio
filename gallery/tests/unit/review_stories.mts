// Des histoires à deux auteurs, au hasard, pour les essais de la revue.
//
// L'agent et l'auteur ajoutent, retirent, récrivent, retouchent, déplacent,
// coupent et réunissent à tour de rôle ; un modèle tient à part le texte que
// l'auteur aurait sans l'agent. Toute phrase neuve et tout mot changé portent
// une marque : `a12` vient de l'agent, `u13` de l'auteur, `b14` était là avant.

type Words = readonly string[];
/** Une phrase, à l'écran et telle qu'elle serait sans l'agent. */
interface Sentence { live: Words | null; mine: Words | null }
/** Un paragraphe, ou une figure. `cutFrom` : l'agent l'a coupé de ce
 * paragraphe ; sans lui, ils n'en font qu'un. */
interface Block { figure: boolean; gap: string; sentences: Sentence[]; cutFrom?: Block }

export interface Story {
  /** Dernier moment où l'on savait tout : le texte, et le même sans l'agent. */
  since: {base: string; text: string};
  writes: {before: string; after: string}[];
  live: string;
  /** Ce que serait le texte vivant sans l'agent. */
  expected: string;
  /** Les gestes, pour lire une faute. */
  path: string[];
  /** Phrases que l'agent avait retouchées avant que l'auteur ne les récrive :
   * elles peuvent revenir ou non. */
  optional: Set<string>;
  /** Tout ce que l'auteur a eu un jour : en revoir une de trop ne perd rien. */
  former: Set<string>;
}

export const GESTURES = "insert,insert,delete,rewrite,word,word,word,paragraph,remove,move,split,join".split(",");

const ENDINGS = "al,ed,er,ing,ion,ous,ly,ness,ate,ic".split(",");
const RARE = Array.from({length: 900}, (_, k) => "bcdfglmnprstv"[k % 13]! + "aeiou"[k % 5]! + "bdklmnprst"[k % 10]!
  + "aeiou"[Math.floor(k / 5) % 5]! + "cdglmnrstv"[Math.floor(k / 10) % 10]! + ENDINGS[Math.floor(k / 7) % 10]!);
const COMMON = "the of a in and with to is are over that from this".split(" ");

const spell = (words: Words): string => { const text = `${words.join(" ")}.`; return text[0]!.toUpperCase() + text.slice(1); };
const same = (a: Words | null, b: Words | null): boolean => a === b || (!!a && !!b && a.join(" ") === b.join(" "));
const untouched = (block: Block): boolean => block.sentences.every(({live, mine}) => same(live, mine));

function chance(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Raconte l'histoire `seed`. `decisions` : des passages se décident en route. */
export function tell(seed: number, decisions: boolean, gestures: readonly string[] = GESTURES): Story {
  const next = chance(seed);
  const count = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  let serial = 0;
  const mark = (tag: string): string => `${tag}${serial += 1}`;
  const words = (tag: string): Words => {
    const list = Array.from({length: count(8, 22)}, () => (next() < 0.35 ? pick(COMMON) : pick(RARE)));
    list[count(0, list.length - 1)] = mark(tag);
    return list;
  };
  const born = (agent: boolean, tag = agent ? "a" : "u"): Sentence => { const list = words(tag); return {live: list, mine: agent ? null : list}; };
  const compose = (size: number, agent: boolean, tag?: string): Block => {
    const figure = next() < 0.2, gap = next() < 0.5 ? " " : "\n";
    return {figure, gap, sentences: Array.from({length: figure ? 1 : size}, () => born(agent, tag))};
  };

  let live = Array.from({length: count(3, 6)}, () => compose(count(1, 4), false, "b")), mine = [...live];
  const optional = new Set<string>(), former = new Set<string>(), path: string[] = [];

  const read = (block: Block, side: keyof Sentence): string => {
    const said = block.sentences.flatMap((sentence) => sentence[side] ? [spell(sentence[side])] : []);
    if (!block.figure || !said.length) return said.join(block.gap);
    return `\\begin{figure}\n\\centering\n\\caption{${said.join(" ")}}\n\\end{figure}`;
  };
  const render = (side: keyof Sentence): string => {
    let out = "", last: Block | null = null;
    for (const block of side === "live" ? live : mine) {
      const text = read(block, side);
      if (!text) continue;
      const together = side === "mine" && block.cutFrom && block.cutFrom === last;
      out += (out && (together ? block.gap : "\n\n")) + text;
      last = block;
    }
    return out && `${out}\n`;
  };
  const brief = (text: string): string => text.replace(/\n/g, "⏎").slice(0, 60);
  const remember = (): void => { for (const {sentences} of mine) for (const {mine: list} of sentences) if (list) former.add(spell(list)); };
  /** Place, dans le texte sans l'agent, juste après ce qui précède à l'écran. */
  const mirrored = (index: number): number => {
    for (let k = index - 1; k >= 0; k -= 1) {
      const at = mine.indexOf(live[k]!);
      if (at >= 0 && read(live[k]!, "mine")) return at + 1;
    }
    return 0;
  };

  const act = (agent: boolean): void => {
    const shown = live.filter((block) => read(block, "live"));
    if (!shown.length) return;
    const block = pick(shown), at = live.indexOf(block), gesture = pick(gestures);
    const said = block.sentences.filter((sentence) => sentence.live), sentence = pick(said), index = block.sentences.indexOf(sentence);
    const own = same(sentence.live, sentence.mine), who = agent ? "agent" : "auteur";
    const tellIt = (what: string): void => { path.push(`${who} ${what}`); };
    if (gesture === "insert") {
      if (block.figure) return;
      const added = born(agent);
      block.sentences.splice(next() < 0.5 ? index : index + 1, 0, added);
      tellIt(`ajoute ${brief(spell(added.live!))}`);
    } else if (gesture === "delete") {
      if (block.figure || said.length < 2 || (!agent && !own)) return;
      tellIt(`ôte ${brief(spell(sentence.live!))}`);
      sentence.live = null;
      if (!agent) sentence.mine = null;
    } else if (gesture === "rewrite") {
      if (!agent && !own && sentence.mine) optional.add(spell(sentence.mine));
      tellIt(`récrit ${brief(spell(sentence.live!))}`);
      sentence.live = words(agent ? "a" : "u");
      if (!agent) sentence.mine = sentence.live;
    } else if (gesture === "word") {
      const k = count(0, sentence.live!.length - 1), fresh = mark(agent ? "a" : "u"), was = sentence.live![k]!;
      const changed = (list: Words): Words => list.map((word, n) => (n === k ? fresh : word));
      const {live: shownWords, mine: mineWords} = sentence;
      if (!agent && !own) {
        // Un mot changé dans une phrase que l'agent a retouchée ailleurs va des
        // deux côtés, tant qu'on sait encore à qui elle est.
        if (!mineWords || mineWords.length !== shownWords!.length || mineWords[k] !== was) return;
        const differs = shownWords!.map((word, n) => word !== mineWords[n]);
        if (differs[k - 1] || differs[k + 1] || differs.filter(Boolean).length > 3) return;
        sentence.mine = changed(mineWords);
      }
      sentence.live = changed(shownWords!);
      if (!agent && own) sentence.mine = sentence.live;
      tellIt(`change un mot : ${was} → ${fresh}`);
    } else if (gesture === "paragraph") {
      const added = compose(count(1, 2), agent), to = next() < 0.5 ? at : at + 1;
      if (!agent) mine.splice(mirrored(to), 0, added);
      live.splice(to, 0, added);
      tellIt(`ajoute un paragraphe ${brief(read(added, "live"))}`);
    } else if (gesture === "remove") {
      if (shown.length < 3 || (!agent && !untouched(block))) return;
      tellIt(`ôte le paragraphe ${brief(read(block, "live"))}`);
      for (const one of block.sentences) { one.live = null; if (!agent) one.mine = null; }
    } else if (gesture === "move") {
      const after = pick(shown);
      if (after === block || shown.length < 3 || (!agent && !read(block, "mine"))) return;
      tellIt(`déplace ${brief(read(block, "live"))} après ${brief(read(after, "live"))}`);
      live = live.filter((other) => other !== block);
      const to = live.indexOf(after) + 1;
      if (!agent) {
        for (const other of mine) if (other.cutFrom === block) other.cutFrom = undefined;
        block.cutFrom = undefined;
        mine = mine.filter((other) => other !== block);
        mine.splice(mirrored(to), 0, block);
      }
      live.splice(to, 0, block);
    } else if (gesture === "split") {
      if (block.figure || said.length < 2 || !untouched(block) || sentence === said[0]) return;
      tellIt(`coupe avant ${brief(spell(sentence.live!))}`);
      const rest: Block = {figure: false, gap: block.gap, sentences: block.sentences.splice(index), cutFrom: agent ? block : undefined};
      for (const other of mine) if (other.cutFrom === block) other.cutFrom = rest;
      live.splice(at + 1, 0, rest);
      mine.splice(mine.indexOf(block) + 1, 0, rest);
    } else if (gesture === "join") {
      const after = live.slice(at + 1).find((other) => read(other, "live"));
      if (agent || !after || block.figure || after.figure || !untouched(block) || !untouched(after)) return;
      const from = mine.indexOf(block), to = mine.indexOf(after);
      if (from < 0 || to < from || mine.slice(from + 1, to).some((other) => read(other, "mine"))) return;
      tellIt(`réunit ${brief(read(block, "live"))} et ${brief(read(after, "live"))}`);
      for (const other of mine) if (other.cutFrom === after) other.cutFrom = block;
      block.sentences.push(...after.sentences);
      live = live.filter((other) => other !== after);
      mine = mine.filter((other) => other !== after);
    }
    // Une phrase de l'auteur dans un paragraphe de l'agent y reste, seule.
    if (!agent && live.includes(block) && !mine.includes(block) && read(block, "mine")) mine.splice(mirrored(live.indexOf(block)), 0, block);
    remember();
    // Une phrase retirée par l'agent et une autre ajoutée au même endroit ne se
    // distinguent pas d'une phrase récrite.
    for (const {sentences} of live) for (let k = 0; k + 1 < sentences.length; k += 1) {
      const pair = [sentences[k]!, sentences[k + 1]!], gone = pair.find((one) => !one.live && one.mine), come = pair.find((one) => one.live && !one.mine);
      if (gone && come) sentences.splice(k, 2, {live: come.live, mine: gone.mine});
    }
  };

  const writes: Story["writes"] = [];
  let since = {base: render("live"), text: render("live")};
  remember();
  for (let turn = count(1, 3); turn > 0; turn -= 1) {
    if (writes.length) for (let k = count(0, 2); k > 0; k -= 1) act(false);
    const before = render("live");
    for (let k = count(1, 3); k > 0; k -= 1) act(true);
    const after = render("live");
    if (after !== before) { writes.push({before, after}); path.push("—"); }
    if (decisions && writes.length && next() < 0.4) {
      since = {base: render("mine"), text: render("live")};
      writes.length = 0;
      path.push("(décision)");
    }
  }
  for (let k = count(1, 3); k > 0; k -= 1) act(false);
  return {since, writes, live: render("live"), expected: render("mine"), path, optional, former};
}

const FIGURE = /\\(?:begin|end)\{figure\}|\\centering|\\caption\{|\}/g;
const sentencesOf = (text: string): string[] => text.replace(FIGURE, " ").split(/(?<=\.)\s+/).map((part) => part.trim()).filter(Boolean);
const paragraphsOf = (text: string): string[] => text.trim().split(/\n\n+/);

/** Ce qui cloche dans le texte rendu, ou null. `lost` : l'auteur y perd, ou un
 * mot de l'agent reste. Le reste (une ancienne phrase de trop, un ordre, un
 * blanc) se voit et se corrige. */
export function judge({expected, optional, former}: Story, got: string): {what: string; lost: boolean} | null {
  if (got === expected) return null;
  if (/\ba\d+\b/i.test(got)) return {what: "un mot de l'agent est resté", lost: true};
  const typed = (text: string): string => (text.match(/\bu\d+\b/gi) ?? []).map((word) => word.toLowerCase()).sort().join(" ");
  if (typed(got) !== typed(expected)) return {what: "un mot de l'auteur est perdu ou doublé", lost: true};
  const missing = sentencesOf(expected), extra: string[] = [];
  for (const sentence of sentencesOf(got)) {
    const at = missing.indexOf(sentence);
    if (at >= 0) missing.splice(at, 1); else extra.push(sentence);
  }
  if (missing.some((sentence) => !optional.has(sentence))) return {what: "une phrase n'est pas revenue", lost: true};
  if (extra.some((sentence) => !former.has(sentence))) return {what: "une phrase est abîmée", lost: true};
  if (extra.length || missing.length) return {what: "une ancienne phrase de trop", lost: false};
  const [a, b] = [paragraphsOf(got), paragraphsOf(expected)];
  if (a.join("\n") === b.join("\n")) return {what: "des blancs", lost: false};
  return {what: [...a].sort().join("\n") === [...b].sort().join("\n") ? "l'ordre des paragraphes" : "des paragraphes coupés autrement", lost: false};
}

// ── Du code ───────────────────────────────────────────────────────────────────

interface Row { text: string; who: Turn; gone?: Turn }
type Turn = "start" | "agent" | "author";

export interface CodeStory {
  since: {base: string; text: string};
  writes: {before: string; after: string}[];
  live: string;
  /** Les lignes qui restent sans l'agent, et celles de l'auteur parmi elles. */
  expected: string[];
  mine: Set<string>;
}

const ROWS: readonly ((k: number) => string)[] = [
  (k) => `value_${k} = melt(${k}, rate=0.${k})`, (k) => `print("step ${k}: %.2f" % total_${k})`, (k) => `if depth_${k} > ${k}:`,
  (k) => `return scale_${k} * ${k}`, (k) => `# note ${k} on the surface energy`, (k) => `"""Compute part ${k} of the melt model."""`,
];

/** Une histoire à deux dans un fichier de code : chacun ajoute, change ou retire
 * des lignes entières, et l'agent touche aussi à celles de l'auteur. */
export function tellCode(seed: number): CodeStory {
  const random = chance(seed), pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  let next = 100;
  const row = (who: Turn, indent = pick(["", "    ", "        "])): Row => ({text: indent + pick(ROWS)(next++), who});
  const rows: (Row | null)[] = Array.from({length: 4}, () => [...Array.from({length: 2 + Math.floor(random() * 4)}, () => row("start")), null]).flat();
  const show = (): string => `${rows.filter((line) => !line?.gone).map((line) => line?.text ?? "").join("\n")}\n`;
  const act = (who: "agent" | "author"): void => {
    const live = rows.flatMap((line, at) => (line && !line.gone ? [{line, at}] : [])), gesture = pick(["insert", "insert", "change", "remove"]);
    const {line, at} = pick(gesture === "insert" || who === "agent" ? live : live.filter((place) => place.line.who !== "agent"));
    const indent = /^ */.exec(line.text)![0];
    if (gesture === "insert") rows.splice(at + (random() < 0.5 ? 0 : 1), 0, ...Array.from({length: 1 + Math.floor(random() * 3)}, () => row(who, indent)));
    else if (gesture === "remove") line.gone = who;
    else rows.splice(at, 1, {...line, gone: who}, row(who, indent));
  };
  const start = show(), writes: CodeStory["writes"] = [];
  for (let turn = 1 + Math.floor(random() * 3); turn; turn -= 1) {
    const before = show();
    for (let k = 1 + Math.floor(random() * 3); k; k -= 1) act("agent");
    writes.push({before, after: show()});
    for (let k = Math.floor(random() * 3); k; k -= 1) act("author");
  }
  const kept = rows.filter((line): line is Row => !!line && line.who !== "agent" && line.gone !== "author");
  return {since: {base: start, text: start}, writes, live: show(), expected: kept.map((line) => line.text), mine: new Set(kept.filter((line) => line.who === "author").map((line) => line.text))};
}

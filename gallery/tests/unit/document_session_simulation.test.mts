// L'auteur tape et enregistre, l'agent écrit sur le disque, la sonde passe
// toutes les deux secondes, et le disque prend son temps : les réponses se
// croisent, certaines se perdent. Le temps est simulé, le hasard est semé.
//
// Quoi qu'il arrive : chaque mot de l'auteur reste une fois, et une seule, dans
// l'éditeur ; ce qui passe pour une écriture de l'agent n'apporte que ses mots.
import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";

const asset = (name: string) => readFile(new URL(`../../assets/${name}`, import.meta.url), "utf8");
const context: any = vm.createContext({console});
vm.runInContext(await asset("diff.min.js"), context);
vm.runInContext(await asset("studio_core.bundle.js"), context);
const {createDocumentSession, createDiskMerge} = context.AtelierStudioCore;
const merge = createDiskMerge(() => context.Diff, "chapitre.tex");

/** Hasard reproductible (mulberry32). */
function dice(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {next, below: (n: number): number => Math.floor(next() * n), chance: (p: number): boolean => next() < p};
}

/** Temps simulé : ce qui attend repart dans l'ordre des dates. */
function clock() {
  const waiting: {at: number; order: number; wake: () => void}[] = [];
  let now = 0, order = 0;
  return {
    get now() { return now; },
    sleep: (ms: number) => new Promise<void>((wake) => { waiting.push({at: now + ms, order: order++, wake}); }),
    async runTo(end: number): Promise<void> {
      for (;;) {
        waiting.sort((a, b) => a.at - b.at || a.order - b.order);
        if (!waiting.length || waiting[0]!.at > end) break;
        const {at, wake} = waiting.shift()!;
        now = at;
        wake();
        await new Promise((resolve) => setImmediate(resolve));
      }
      now = end;
    },
  };
}

const words = (text: string): string[] => text.match(/[ua]\d+/g) ?? [];
const added = (before: string, after: string): string[] => { const had = new Set(words(before)); return words(after).filter((word) => !had.has(word)); };
const START = Array.from({length: 8}, (_, i) => `Paragraphe ${i}.`).join("\n\n") + "\n";

async function play(seed: number, {slow = 1, lost = 0, busy = false} = {}) {
  const {below, chance} = dice(seed), time = clock();
  let disk = {text: START, mtime: 1}, buffer = "", names = 0, looking = false, locked = false;
  const typed: string[] = [], written: string[] = [], log: string[] = [];
  /** Mots de l'agent que l'éditeur a vus passer : à l'ouverture, puis dans l'historique. */
  const seen = new Set<string>();
  const say = (line: string): void => { log.push(`${String(time.now).padStart(6)} ${line}`); };
  const check = (ok: boolean, what: string): void => {
    if (!ok) assert.fail(`graine ${seed} : ${what}\n${log.slice(-40).join("\n")}\ntampon : ${words(buffer).join(" ")}\ndisque : ${words(disk.text).join(" ")}`);
  };
  /** Un mot de plus : au bout d'un paragraphe, ou dans un paragraphe à lui. */
  const insert = (text: string, word: string): string => {
    const blocks = text.trimEnd().split("\n\n"), at = below(blocks.length);
    if (chance(.4)) blocks.splice(at + 1, 0, `${word}.`);
    else blocks[at] += ` ${word}`;
    return blocks.join("\n\n") + "\n";
  };
  const travel = () => time.sleep(slow * (chance(.15) ? 1500 + below(4000) : 2 + below(40)));
  const answer = async <T,>(act: () => T): Promise<T> => {
    await travel();
    if (chance(lost / 2)) throw new Error("coupure");
    const result = act();
    await travel();
    if (chance(lost)) throw new Error("coupure");
    return result;
  };
  const session = createDocumentSession({
    read: () => answer(() => ({...disk})),
    stat: () => answer(() => disk.mtime),
    write: (text: string, mtime: number) => answer(() => {
      if (mtime !== disk.mtime) { say(`refusé (${mtime} ≠ ${disk.mtime})`); return {error: "conflit", mtime: disk.mtime}; }
      disk = {text, mtime: disk.mtime + 1};
      say(`disque ${disk.mtime} : ${words(text).join(" ")}`);
      return {mtime: disk.mtime};
    }),
    getText: () => buffer,
    applyText: (text: string, reason: string) => {
      check(!looking || reason === "load", "le document change pendant qu'on regarde une vieille version");
      buffer = text;
    },
    busy: () => looking,
    externalReload: "when-clean", conflictPolicy: "merge", merge,
    onEvent: (event: any) => {
      const external = event.kind.startsWith("external") || event.kind === "conflict";
      const before = event.previousText, after = event.text ?? event.snapshot?.text;
      say(`${event.kind} ${typeof before === "string" && typeof after === "string" ? `+${added(before, after).join(" +")} -${added(after, before).join(" -")}` : event.message ?? ""}`);
      if (typeof after === "string" && (external || event.kind === "loaded")) for (const word of words(after)) seen.add(word);
      if (typeof before !== "string" || typeof after !== "string") return;
      if (external) {
        check(added(before, after).every((word) => word.startsWith("a")), "un mot de l'auteur passe pour l'agent");
        check(added(after, before).length === 0, "ce que l'auteur a refusé ou écrit passe pour effacé par l'agent");
      } else check(added(before, after).every((word) => word.startsWith("u")), "un mot de l'agent passe pour l'auteur");
    },
  });
  const intact = (): void => {
    const counts = new Map<string, number>();
    for (const word of words(buffer)) counts.set(word, (counts.get(word) ?? 0) + 1);
    for (const word of typed) check(counts.get(word) === 1, `« ${word} » est ${counts.get(word) ?? 0} fois dans l'éditeur`);
    for (const [word, count] of counts) check(count === 1, `« ${word} » est en double`);
  };
  const poll = async (): Promise<void> => { for (;;) { await time.sleep(2000); void session.pollOnce(); } };
  const open = async (): Promise<void> => {
    for (;;) try { await session.load(); say("ouvert"); return; } catch { await time.sleep(300); }
  };
  const opening = open();
  void poll();
  await time.runTo(1);
  const agent = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      await time.sleep(200 + below(9000));
      const word = `a${++names}`;
      written.push(word);
      disk = {text: insert(disk.text, word), mtime: disk.mtime + 1};
      say(`agent ${word} -> ${disk.mtime}`);
    }
  };
  const author = async (): Promise<void> => {
    await opening;
    for (let i = 0; i < 40; i++) {
      await time.sleep(chance(.5) ? 60 + below(200) : 500 + below(2500));
      if (locked) continue;
      if (busy && chance(.15)) { looking = !looking; say(looking ? "regarde une vieille version" : "revient au présent"); }
      if (looking) continue;
      if (chance(.6)) {
        const word = `u${++names}`;
        typed.push(word);
        buffer = insert(buffer, word);
        session.markDirty();
        say(`tape ${word}`);
      } else if (chance(.75)) { say("⌘S"); void session.save(); }
      else {
        const theirs = words(buffer).filter((word) => word.startsWith("a"));
        if (!theirs.length) continue;
        const word = theirs[below(theirs.length)]!;
        const text = buffer.replace(new RegExp(` ${word}\\b|${word}\\.\\n\\n|\\n\\n${word}\\.`), "");
        say(`refuse ${word}`);
        locked = true;
        const done = (ok: unknown): void => { locked = false; say(ok ? "refus gardé" : "refus impossible"); };
        void session.replace(text).then(done, () => done(false));
      }
      intact();
    }
  };
  void agent();
  void author();
  for (let at = 500; at <= 90_000; at += 500) { await time.runTo(at); if (session.state.baseline !== null) intact(); }
  // Tout se calme : quelques ⌘S suffisent pour que le fichier porte l'écran.
  looking = false;
  for (let i = 0; i < 12 && (session.state.dirty || disk.text !== buffer); i++) {
    void session.save();
    await time.runTo(time.now + 20_000 * slow);
  }
  intact();
  check(disk.text === buffer, "le fichier ne porte pas ce qui est à l'écran");
  check(!session.state.dirty, "l'éditeur se croit encore modifié");
  for (const word of written) check(seen.has(word), `« ${word} », écrit par l'agent, n'est nulle part dans l'historique`);
}

const rounds = async (count: number, options: Parameters<typeof play>[1]): Promise<void> => {
  for (let seed = 1; seed <= count; seed++) await play(seed, options);
};

test("au hasard : un disque rapide", () => rounds(150, {slow: .1}));
test("au hasard : un disque lent", () => rounds(150, {slow: 1}));
test("au hasard : un disque lent, des réponses perdues", () => rounds(150, {slow: 1, lost: .08}));
test("au hasard : pendant qu'on regarde de vieilles versions", () => rounds(150, {slow: 1, lost: .04, busy: true}));

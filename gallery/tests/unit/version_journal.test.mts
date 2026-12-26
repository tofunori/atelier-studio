// Journal des versions, côté éditeur (2026-12-23) : un enregistrement ne coûte
// que ce qu'il change, rien de ce que l'auteur a fait ne se perd, et aucun
// refus du serveur ne bloque la suite.
import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import {FakeVersions, sha256} from "./versions_server.mts";
import type {VersionJournal} from "../../src/studio/core/version_journal.ts";

const bundle = await readFile(new URL("../../assets/studio_core.bundle.js", import.meta.url), "utf8");
const context = vm.createContext({console, TextEncoder});
vm.runInContext(bundle, context);
const core = context.AtelierStudioCore as {VersionJournal: typeof VersionJournal; sha256(text: string): string};
const open = (server?: FakeVersions): VersionJournal => {
  const journal = new core.VersionJournal();
  if (server) assert.equal(journal.absorb(server.state()), true);
  return journal;
};

/** Envoie tout ce qui reste, comme le fait la page. Rend le nombre d'envois. */
function flush(journal: VersionJournal, server: FakeVersions): number {
  for (let posts = 0; ; posts++) {
    assert.ok(posts < 50, "l'envoi ne finit pas");
    const batch = journal.batch();
    if (!batch) return posts;
    const {status, body} = server.post(JSON.parse(JSON.stringify({expectedRevision: journal.revision, ops: batch.ops})));
    if (body.ok) journal.acknowledge(batch, body.revision);
    else if (status === 409) assert.equal(journal.absorb(body.state), true);
    else if (status === 422) assert.equal(journal.resend(body.hashes), true);
    else journal.refuse(batch);
  }
}

const PAPER = Array.from({length: 40}, (_, i) => `Paragraphe ${i} : l’albédo de la glace baisse.\nDeuxième ligne du paragraphe ${i}.\n`).join("\n");
const edit = (text: string, i: number, word: string): string => text.replace(`Paragraphe ${i} :`, `Paragraphe ${i} ${word} :`);
const save = (journal: VersionJournal, id: string, before: string, after: string, ts: number, source = "user-save"): void => {
  journal.record({id, before, after, ts, source, status: "applied"});
  journal.setCurrent(after, ts);
};
const story = (journal: VersionJournal) => Array.from(journal.steps, (step) => [step.id, sha256(step.before), sha256(step.after)]);

test("l'empreinte d'un texte est celle du serveur", () => {
  for (const text of ["", "a", "é€😀", "x".repeat(55), "x".repeat(56), "y".repeat(63), "y".repeat(64), PAPER]) {
    assert.equal(core.sha256(text), sha256(text));
  }
});

test("un enregistrement n'envoie que le nouveau texte, et rien ne part pour rien", () => {
  const server = new FakeVersions(), journal = open(server);
  journal.anchorAt(PAPER, {kind: "git", sha: "abc", ts: 1});
  const one = edit(PAPER, 3, "un"), two = edit(one, 20, "deux");
  save(journal, "a", PAPER, one, 10);
  assert.equal(flush(journal, server), 1);
  save(journal, "b", one, two, 20);
  const batch = journal.batch()!;
  assert.deepEqual(Array.from(batch.hashes), [sha256(two)]);
  assert.equal(flush(journal, server), 1);
  assert.equal(journal.batch(), null);
  assert.equal(journal.draft(), null);
  assert.deepEqual(server.steps.map((step) => step.id), ["a", "b"]);
  assert.equal(server.text(server.current!.hash), two);
  assert.equal(server.base!.sha, "abc");
});

test("un journal relu rend chaque texte au caractère près", () => {
  const server = new FakeVersions(), journal = open(server);
  journal.anchorAt(PAPER);
  let text = PAPER;
  const texts = [text];
  for (let i = 0; i < 300; i++) {
    const next = edit(text, i % 40, `v${i}`);
    save(journal, `s${String(i).padStart(3, "0")}`, text, next, 100 + i);
    texts.push(text = next);
  }
  flush(journal, server);
  const reread = open(server);
  assert.equal(reread.steps.length, 300);
  for (const at of [299, 0, 63, 64, 65, 150, 151, 128, 7]) {
    assert.equal(reread.steps[at]!.before, texts[at]);
    assert.equal(reread.steps[at]!.after, texts[at + 1]);
  }
  assert.equal(reread.current!.text, text);
  assert.equal(reread.anchor!.text, PAPER);
});

test("l'écart d'un pas ne contient que les lignes touchées", () => {
  const server = new FakeVersions(), journal = open(server);
  journal.anchorAt(PAPER);
  const next = edit(PAPER, 5, "retouché").replace("Deuxième ligne du paragraphe 5.\n", "");
  save(journal, "a", PAPER, next, 10);
  const lines = ([before, after]: [string, string]) => [before.split("\n").filter((line) => /graphe 5\b/.test(line)).length, after.split("\n").filter((line) => /graphe 5\b/.test(line)).length];
  assert.deepEqual(lines(journal.gap(journal.steps[0]!)), [2, 1]);
  assert.ok(journal.gap(journal.steps[0]!)[0].length < 200);
  flush(journal, server);
  const reread = open(server);
  assert.deepEqual(lines(reread.gap(reread.steps[0]!)), [2, 1]);
  assert.ok(reread.gap(reread.steps[0]!)[0].length < 200);
});

test("une autre vue a écrit entre-temps : les deux histoires se rejoignent", () => {
  const server = new FakeVersions("/x/m.tex", {revision: 3, base: PAPER, current: PAPER});
  const left = open(server), right = open(server);
  const one = edit(PAPER, 1, "gauche"), two = edit(PAPER, 2, "droite");
  save(left, "left", PAPER, one, 20);
  save(right, "right", PAPER, two, 10);
  assert.equal(flush(left, server), 1);
  assert.equal(flush(right, server), 2);
  assert.deepEqual(server.steps.map((step) => step.id), ["right", "left"]);
  assert.deepEqual(story(right), server.steps.map((step) => [step.id, step.fromHash, step.toHash]));
  assert.equal(server.text(server.current!.hash), one, "l'écriture la plus récente est l'état courant");
});

test("deux vues du même document : une écriture ne se raconte qu'une fois", () => {
  const server = new FakeVersions("/x/m.tex", {revision: 3, base: PAPER, current: PAPER});
  const left = open(server), right = open(server);
  const one = edit(PAPER, 1, "auteur"), two = edit(one, 2, "agent");
  // L'auteur enregistre à gauche ; la vue de droite relit le fichier.
  save(left, "gauche", PAPER, one, 20);
  save(right, "droite", PAPER, one, 21, "external-reload");
  flush(left, server);
  flush(right, server);
  assert.deepEqual(server.steps.map((step) => [step.id, step.source]), [["gauche", "user-save"]]);
  assert.deepEqual(story(right).map(([id]) => id), ["gauche"], "rien à décider à droite");
  // L'agent écrit : les deux vues le voient, une seule le raconte.
  save(right, "agent-d", one, two, 30, "external-reload");
  save(left, "agent-g", one, two, 31, "external-reload");
  flush(right, server);
  flush(left, server);
  assert.deepEqual(server.steps.map((step) => step.id), ["gauche", "agent-d"]);
  assert.equal(left.decision("agent-d"), null, "ce que l'agent a écrit reste à décider");
});

test("deux vues : la mienne enregistre, l'autre l'a déjà raconté comme venu d'ailleurs", () => {
  const server = new FakeVersions("/x/m.tex", {revision: 3, base: PAPER, current: PAPER});
  const left = open(server), right = open(server);
  const one = edit(PAPER, 1, "auteur");
  save(right, "droite", PAPER, one, 21, "external-reload");
  save(left, "gauche", PAPER, one, 20);
  flush(right, server);
  flush(left, server);
  assert.deepEqual(server.steps.map((step) => step.id), ["droite"]);
  assert.equal(left.decision("droite")?.accepted, true);
  const reread = open(server);
  assert.equal(reread.decision("droite")?.accepted, true, "l'auteur n'a pas à accepter ses propres mots");
});

test("écrits à la même milliseconde, c'est l'état d'ici qui reste courant", () => {
  const server = new FakeVersions("/x/m.tex", {revision: 1, base: PAPER, current: PAPER});
  const left = open(server), right = open(server);
  save(left, "left", PAPER, edit(PAPER, 1, "gauche"), 20);
  save(right, "right", PAPER, edit(PAPER, 2, "droite"), 20);
  flush(left, server);
  flush(right, server);
  assert.equal(right.current!.text, edit(PAPER, 2, "droite"));
  assert.equal(server.text(server.current!.hash), right.current!.text);
});

test("vingt mille pas sans serveur se relisent tous", () => {
  const journal = open();
  let text = "Un paragraphe.\n";
  for (let i = 0; i < 20_000; i++) {
    const next = `Un paragraphe ${i}.\n`;
    journal.record({id: String(i).padStart(5, "0"), before: text, after: next, ts: i, source: "user-save", status: "applied"});
    text = next;
  }
  for (const at of [19_999, 0, 10_000]) assert.equal(journal.steps[at]!.after, `Un paragraphe ${at}.\n`);
});

test("une réponse perdue ne double rien", () => {
  const server = new FakeVersions(), journal = open(server);
  journal.anchorAt(PAPER);
  save(journal, "a", PAPER, edit(PAPER, 1, "un"), 10);
  const batch = journal.batch()!;
  server.post({expectedRevision: 0, ops: batch.ops as Record<string, any>[]});
  assert.equal(flush(journal, server), 1);
  assert.deepEqual(server.steps.map((step) => step.id), ["a"]);
  assert.equal(journal.batch(), null);
});

test("un texte que le serveur a oublié repart avec le pas", () => {
  const server = new FakeVersions(), journal = open(server);
  journal.anchorAt(PAPER);
  const one = edit(PAPER, 1, "un"), two = edit(one, 2, "deux");
  save(journal, "a", PAPER, one, 10);
  flush(journal, server);
  server.current = {hash: server.base!.hash, ts: 11};
  server.forget(1);
  journal.revision = server.revision;
  save(journal, "b", one, two, 20);
  assert.equal(flush(journal, server), 2);
  assert.equal(server.text(server.steps[0]!.fromHash), one);
});

test("ce que le serveur oublie n'emporte pas ce qui n'est pas encore parti", () => {
  const server = new FakeVersions(), journal = open(server);
  journal.anchorAt(PAPER);
  const texts = [PAPER];
  for (let i = 0; i < 24; i++) texts.push(edit(texts[i]!, i, `v${i}`));
  for (let i = 0; i < 12; i++) save(journal, `s${i + 10}`, texts[i]!, texts[i + 1]!, 100 + i);
  flush(journal, server);
  for (let i = 12; i < 24; i++) save(journal, `s${i + 10}`, texts[i]!, texts[i + 1]!, 100 + i);
  server.forget(12);
  server.current = {hash: server.base!.hash, ts: 1};
  server.forget(0);
  flush(journal, server);
  assert.deepEqual(Array.from(journal.steps, (step) => [step.before, step.after]), texts.slice(12, 24).map((text, i) => [text, texts[i + 13]]));
  assert.deepEqual(story(journal), server.steps.map((step) => [step.id, step.fromHash, step.toHash]));
});

test("à la même milliseconde, l'ordre est celui du serveur", () => {
  const server = new FakeVersions(), journal = open(server);
  journal.anchorAt(PAPER);
  save(journal, "b", edit(PAPER, 1, "un"), edit(PAPER, 2, "deux"), 10);
  save(journal, "a", PAPER, edit(PAPER, 1, "un"), 10);
  assert.deepEqual(Array.from(journal.steps, (step) => step.id), ["a", "b"]);
  flush(journal, server);
  assert.deepEqual(server.steps.map((step) => step.id), ["a", "b"]);
});

test("un pas que le serveur refuse est mis de côté, les suivants passent", () => {
  const server = new FakeVersions(), journal = open(server);
  journal.anchorAt(PAPER);
  const one = edit(PAPER, 1, "un"), two = edit(one, 2, "deux"), three = edit(two, 3, "trois");
  save(journal, "a", PAPER, one, 10);
  save(journal, "bad", one, two, 20);
  save(journal, "c", two, three, 30);
  const post = server.post.bind(server);
  server.post = (body) => body.ops.some((op) => op.intervention?.id === "bad")
    ? {status: 400, body: {ok: false, error: "bad request"}} : post(body);
  flush(journal, server);
  assert.deepEqual(server.steps.map((step) => step.id), ["a", "c"]);
  assert.equal(server.text(server.current!.hash), three);
  assert.equal(journal.steps.length, 3, "l'éditeur garde les trois");
  save(journal, "d", three, PAPER, 40);
  save(journal, "e", PAPER, one, 41);
  assert.equal(flush(journal, server), 1, "la suite repart groupée");
});

test("une décision se garde, se remplace et se retire", () => {
  const server = new FakeVersions(), journal = open(server);
  journal.anchorAt(PAPER);
  const one = edit(PAPER, 1, "un"), adjusted = edit(PAPER, 9, "ajusté");
  save(journal, "a", PAPER, one, 10, "external-reload");
  journal.decide("a", {base: adjusted, text: one});
  flush(journal, server);
  assert.deepEqual(server.review.a, {baseHash: sha256(adjusted), textHash: sha256(one)});
  const before = journal.decision("a");
  assert.equal(before!.base, adjusted);
  journal.accept(journal.steps[0]!);
  assert.deepEqual(Array.from(journal.batch()!.hashes), [], "aucun texte à renvoyer");
  flush(journal, server);
  assert.deepEqual(server.review.a, {baseHash: sha256(one), textHash: sha256(one), accepted: true});
  journal.decide("a", before);
  flush(journal, server);
  assert.equal(server.review.a!.accepted, undefined);
  assert.equal(server.text(server.review.a!.baseHash), adjusted);
  journal.decide("a", null);
  flush(journal, server);
  assert.deepEqual(server.review, {});
  assert.equal(journal.decision("a"), null);
});

test("décidé pendant l'envoi : la nouvelle décision part à son tour", () => {
  const server = new FakeVersions(), journal = open(server);
  journal.anchorAt(PAPER);
  save(journal, "a", PAPER, edit(PAPER, 1, "un"), 10, "external-reload");
  journal.decide("a", {base: PAPER, text: PAPER});
  const batch = journal.batch()!;
  const reply = server.post({expectedRevision: 0, ops: batch.ops as Record<string, any>[]});
  journal.accept(journal.steps[0]!);
  journal.acknowledge(batch, reply.body.revision);
  assert.equal(flush(journal, server), 1);
  assert.equal(server.review.a!.accepted, true);
});

test("la décision d'ici, pas encore dite, l'emporte sur celle du serveur", () => {
  const server = new FakeVersions(), first = open(server);
  first.anchorAt(PAPER);
  save(first, "a", PAPER, edit(PAPER, 1, "un"), 10, "external-reload");
  flush(first, server);
  const second = open(server);
  first.decide("a", {base: PAPER, text: PAPER});
  flush(first, server);
  second.accept(second.steps[0]!);
  flush(second, server);
  assert.equal(server.review.a!.accepted, true);
  first.absorb(server.state());
  assert.equal(first.decision("a")!.accepted, true, "et l'autre vue la reprend");
  second.decide("a", null);
  flush(second, server);
  first.absorb(server.state());
  assert.equal(first.decision("a"), null, "retirée là-bas, retirée ici");
  assert.equal(first.batch(), null);
});

test("189 passages acceptés d'un coup : un envoi, aucun texte", () => {
  const server = new FakeVersions(), journal = open(server);
  journal.anchorAt(PAPER);
  let text = PAPER;
  for (let i = 0; i < 189; i++) {
    const next = edit(text, i % 40, `v${i}`);
    save(journal, `s${String(i).padStart(3, "0")}`, text, next, 100 + i, "external-reload");
    text = next;
  }
  flush(journal, server);
  for (const step of journal.steps) journal.accept(step);
  const batch = journal.batch()!;
  assert.equal(batch.ops.length, 189);
  assert.ok(JSON.stringify(batch.ops).length < 60_000);
  assert.ok(journal.draft()!.length < 40_000);
  assert.equal(flush(journal, server), 1);
});

test("le brouillon rend ce que le serveur n'avait pas", () => {
  const server = new FakeVersions("/x/m.tex", {revision: 2, base: PAPER, current: PAPER});
  const journal = open(server);
  const one = edit(PAPER, 1, "un"), two = edit(one, 2, "deux");
  save(journal, "a", PAPER, one, 10);
  save(journal, "b", one, two, 20);
  const adjusted = edit(PAPER, 9, "ajusté");
  journal.accept(journal.steps[0]!);
  journal.decide("b", {base: adjusted, text: two});
  journal.setMilestone(one, 15);
  const draft = journal.draft()!;
  assert.equal(draft.split("Paragraphe 30 ").length, 2, "le document n'y est qu'une fois");
  // La page s'est fermée sans réponse ; une autre reprend, avant puis après le serveur.
  const next = open();
  assert.equal(next.absorbDraft(draft), true);
  assert.equal(next.steps[1]!.after, two);
  assert.equal(next.absorb(server.state()), true);
  assert.equal(next.current!.text, two);
  assert.equal(next.milestone!.text, one);
  flush(next, server);
  assert.deepEqual(server.steps.map((step) => step.id), ["a", "b"]);
  assert.equal(server.review.a!.accepted, true);
  assert.equal(server.text(server.review.b!.baseHash), adjusted);
  assert.equal(server.text(server.current!.hash), two);
  assert.equal(next.draft(), null);
});

test("un brouillon déjà connu, abîmé ou d'un ancien format ne dérange rien", () => {
  const server = new FakeVersions(), journal = open(server);
  journal.anchorAt(PAPER);
  save(journal, "a", PAPER, edit(PAPER, 1, "un"), 10);
  const draft = journal.draft()!;
  flush(journal, server);
  const next = open();
  next.absorbDraft(draft);
  next.absorb(server.state());
  assert.equal(next.batch(), null);
  assert.equal(next.steps.length, 1);
  for (const raw of ["", "null", "{", '{"v":2,"texts":{}}', draft.replace("glace", "grâce")]) {
    const other = open();
    assert.equal(other.absorbDraft(raw), false, raw.slice(0, 20));
    assert.equal(other.steps.length, 0);
  }
});

test("un état illisible ne change rien", () => {
  const server = new FakeVersions(), journal = open(server);
  journal.anchorAt(PAPER);
  save(journal, "a", PAPER, edit(PAPER, 1, "un"), 10);
  for (const state of [null, {}, {v: 2, texts: {}, interventions: []}, "x"]) assert.equal(journal.absorb(state), false);
  assert.equal(journal.steps.length, 1);
});

test("au hasard : trois vues, un serveur qui oublie, refuse et coupe", () => {
  for (let seed = 1; seed <= 60; seed++) {
    let state = seed * 7919;
    const dice = (sides: number): number => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return Math.floor(state / 0x7fffffff * sides) % sides;
    };
    const server = new FakeVersions();
    const views = [open(server), open(server), open(server)];
    const drafts: (string | null)[] = [null, null, null];
    const written = new Map<string, [string, string]>();
    const forgotten = new Set<string>();
    let disk = PAPER, clock = 100, count = 0;
    for (let turn = 0; turn < 60; turn++) {
      const at = dice(3), view = views[at]!;
      view.anchorAt(PAPER);
      const what = dice(12);
      if (what < 6) {
        const i = dice(40), id = `v${at}-${String(++count).padStart(3, "0")}`;
        const next = disk.replace(new RegExp(`Paragraphe ${i}( t\\d+)? :`), `Paragraphe ${i} t${turn} :`);
        // Deux pas peuvent porter la même milliseconde.
        view.record({id, before: disk, after: next, ts: clock += dice(3), source: dice(3) ? "user-save" : "external-reload", status: "applied"});
        view.setCurrent(next, clock + turn / 100);
        written.set(id, [disk, next]);
        if (!dice(3)) {
          // Une autre vue du même document le voit sur le disque.
          const other = views[(at + 1) % 3]!;
          other.record({id: `${id}-vu`, before: disk, after: next, ts: clock, source: "external-reload", status: "applied"});
          other.setCurrent(next, clock + turn / 100);
          written.set(`${id}-vu`, [disk, next]);
          drafts[(at + 1) % 3] = other.draft();
        }
        disk = next;
      } else if (what === 6 && view.steps.length) {
        const step = view.steps[dice(view.steps.length)]!;
        if (dice(2)) view.accept(step);
        else view.decide(step.id, dice(2) ? {base: PAPER, text: step.after} : null);
      } else if (what === 7) {
        const batch = view.batch();
        // Réponse perdue : le serveur a écrit, la page ne le sait pas.
        if (batch) server.post(JSON.parse(JSON.stringify({expectedRevision: view.revision, ops: batch.ops})));
      } else if (what === 8 && server.steps.length > 12) {
        for (const step of server.steps.slice(0, 3)) forgotten.add(step.id);
        server.forget(3);
      } else if (what === 9) {
        // La page se ferme et se rouvre, avec son brouillon.
        const next = open();
        if (drafts[at]) assert.equal(next.absorbDraft(drafts[at]!), true);
        assert.equal(next.absorb(server.state()), true);
        views[at] = next;
      } else flush(view, server);
      drafts[at] = views[at]!.draft();
    }
    for (const view of views) flush(view, server);
    for (const view of views) { view.absorb(server.state()); flush(view, server); }
    const there = new Map(server.steps.map((step) => [step.id, step]));
    for (const [id, [before, after]] of written) {
      const step = there.get(id);
      if (!step) {
        const told = server.steps.some((other) => other.toHash === sha256(after));
        assert.ok(told || forgotten.has(id) || forgotten.has(id.replace("-vu", "")) || forgotten.has(`${id}-vu`), `${seed} : ${id} perdu`);
        continue;
      }
      assert.equal(server.text(step.fromHash), before);
      assert.equal(server.text(step.toHash), after);
    }
    for (const view of views) {
      view.absorb(server.state());
      assert.deepEqual(story(view), server.steps.map((step) => [step.id, step.fromHash, step.toHash]), `graine ${seed}`);
      for (const step of view.steps) {
        const [before, after] = written.get(step.id)!;
        assert.equal(step.before, before);
        assert.equal(step.after, after);
      }
      assert.equal(view.batch(), null);
      assert.equal(view.draft(), null);
    }
  }
});

test("hors ligne, chaque sauvegarde ne compare que les nouvelles versions voisines", () => {
  const journal = open();
  let text = PAPER;
  for (let i = 0; i < 42; i++) {
    const next = text.replace("Paragraphe 2 ", `Paragraphe 2 ${i} `);
    save(journal, `pas-${i}`, text, next, 100 + i);
    text = next;
    journal.draft();
  }
  const final = text + "Dernière ligne.\n";
  save(journal, "fin", text, final, 200);
  // Compter le travail de comparaison dans un contexte isolé évite les
  // seuils de temps dépendants de la machine. Une seule paire a changé.
  const calls = vm.runInContext(`(() => {
    const read = String.prototype.charCodeAt;
    let count = 0;
    String.prototype.charCodeAt = function(at) { count++; return read.call(this, at); };
    return () => { String.prototype.charCodeAt = read; return count; };
  })()`, context);
  let draft: string | null;
  let comparisons = 0;
  try { draft = journal.draft(); }
  finally { comparisons = calls(); }
  assert.ok(comparisons <= 2 * final.length, String(comparisons));
  const restored = open();
  assert.equal(restored.absorbDraft(draft!), true);
  assert.deepEqual(story(restored), story(journal));
  assert.equal(restored.steps.at(-1)!.after, final);
});

test("un pas intercalé et un acquittement partiel changent les voisins du brouillon", () => {
  const journal = open();
  const one = edit(PAPER, 1, "un"), two = edit(one, 2, "deux"), three = edit(two, 3, "trois");
  save(journal, "a", PAPER, one, 10);
  const first = journal.batch()!;
  save(journal, "c", two, three, 30);
  journal.draft();
  save(journal, "b", one, two, 20);
  const between = open();
  assert.equal(between.absorbDraft(journal.draft()!), true);
  assert.deepEqual(story(between), story(journal));
  journal.acknowledge(first, 1);
  const remaining = open();
  assert.equal(remaining.absorbDraft(journal.draft()!), true);
  assert.deepEqual(story(remaining), story(journal).slice(1));
  assert.equal(remaining.steps[0]!.before, one);
  journal.acknowledge(journal.batch()!, 2);
  assert.equal(journal.draft(), null);
});

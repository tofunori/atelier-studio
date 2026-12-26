import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";

const bundle = await readFile(new URL("../../assets/studio_core.bundle.js", import.meta.url), "utf8");
const context = vm.createContext({console});
vm.runInContext(bundle, context);
const {createDocumentSession, planDraftRestore} = context.AtelierStudioCore;

test("document session loads, saves, and tracks a typed baseline", async () => {
  let text = "initial";
  let disk = {text: "from disk", mtime: 10};
  const events: any[] = [];
  const writes = [];
  const session = createDocumentSession({
    read: async () => disk,
    write: async (next, mtime) => { writes.push({next, mtime}); disk = {text: next, mtime: 11}; return {mtime: 11}; },
    getText: () => text,
    applyText: (next: string) => { text = next; },
    onEvent: (event) => events.push(event.kind),
  });

  await session.load();
  assert.equal(text, "from disk");
  assert.equal(session.state.dirty, false);
  text = "edited";
  session.markDirty();
  assert.equal(await session.save(), true);
  assert.deepEqual(JSON.parse(JSON.stringify(writes)), [{next: "edited", mtime: 10}]);
  assert.deepEqual(events, ["loaded", "saved"]);
  assert.equal(session.state.baseline, "edited");
});

test("when-clean policy ignores external changes while the buffer is dirty", async () => {
  let text = "base";
  let disk = {text: "base", mtime: 1};
  const session = createDocumentSession({
    read: async () => disk,
    write: async () => ({mtime: 1}),
    getText: () => text,
    applyText: (next: string) => { text = next; },
    externalReload: "when-clean",
  });
  await session.load();
  text = "local";
  session.markDirty();
  disk = {text: "agent", mtime: 2};
  assert.equal(await session.pollOnce(), false);
  assert.equal(text, "local");
});

// Audit 2026-10-18, problème 4 : « always » remplaçait le tampon modifié par
// la version disque toutes les 2 s (éditeur de code). C'est désormais un
// alias de « when-clean » : un tampon propre suit le disque, un tampon
// modifié n'est jamais remplacé.
test("always policy reloads a clean buffer but never replaces a dirty one", async () => {
  let text = "base";
  let disk = {text: "base", mtime: 1};
  const events = [];
  const session = createDocumentSession({
    read: async () => disk,
    write: async () => ({mtime: 1}),
    getText: () => text,
    applyText: (next: string) => { text = next; },
    externalReload: "always",
    onEvent: (event) => events.push(event),
  });
  await session.load();
  disk = {text: "agent", mtime: 2};
  assert.equal(await session.pollOnce(), true);
  assert.equal(text, "agent");
  assert.equal(events[1].kind, "external-reload");
  assert.equal(events[1].previousText, "base");
  text = "local";
  session.markDirty();
  disk = {text: "agent 2", mtime: 3};
  assert.equal(await session.pollOnce(), false);
  assert.equal(text, "local", "le tampon modifié reste");
  assert.equal(session.state.dirty, true);
  assert.equal(session.state.mtime, 2, "la garde de la sauvegarde reste armée");
});

test("save conflicts advance the known mtime without clearing dirty state", async () => {
  let text = "local";
  const events: any[] = [];
  const session = createDocumentSession({
    read: async () => ({text: "base", mtime: 1}),
    write: async () => ({error: "conflit", mtime: 2}),
    getText: () => text,
    applyText: (next: string) => { text = next; },
    onEvent: (event) => events.push(event.kind),
  });
  await session.load();
  text = "local";
  session.markDirty();
  assert.equal(await session.save(), false);
  assert.equal(session.state.mtime, 2);
  assert.equal(session.state.dirty, true);
  assert.deepEqual(events, ["loaded", "conflict"]);
});

// Audit 2026-10-18, problème 4 : la politique « reload » remplaçait le
// tampon par la version disque au 409 du ⌘S (LaTeX, code). La politique
// « merge » relit le disque, fusionne et rejoue la sauvegarde.
test("merge conflict policy merges the disk version and retries the save", async () => {
  let text = "a\nb\nc\n";
  let disk = {text: "a\nb\nc\n", mtime: 1};
  const writes: any[] = [];
  const events: any[] = [];
  const session = createDocumentSession({
    read: async () => disk,
    write: async (next: string, mtime: number) => {
      writes.push({next, mtime});
      if (Math.abs(mtime - disk.mtime) > 0.001) return {error: "conflit", mtime: disk.mtime};
      disk = {text: next, mtime: disk.mtime + 1};
      return {mtime: disk.mtime};
    },
    getText: () => text,
    applyText: (next: string) => { text = next; },
    merge: (base: string, local: string, remote: string) =>
      base === "a\nb\nc\n" && remote === "a\nb\nC\n" && local === "A\nb\nc\n" ? "A\nb\nC\n" : null,
    conflictPolicy: "merge",
    onEvent: (event) => events.push(event),
  });
  await session.load();
  text = "A\nb\nc\n";
  session.markDirty();
  disk = {text: "a\nb\nC\n", mtime: 2};
  assert.equal(await session.save(), true);
  assert.equal(text, "A\nb\nC\n", "les deux deltas coexistent");
  assert.equal(disk.text, "A\nb\nC\n", "la sauvegarde rejouée porte la fusion");
  assert.deepEqual(writes.map((write) => write.mtime), [1, 2]);
  assert.equal(session.state.dirty, false);
  assert.deepEqual(events.map((event) => event.kind), ["loaded", "external-merge", "saved"]);
});

test("merge conflict policy keeps the buffer when the merge fails and reports the disk version", async () => {
  let text = "base";
  let disk = {text: "base", mtime: 1};
  const events: any[] = [];
  const session = createDocumentSession({
    read: async () => disk,
    write: async (next: string, mtime: number) => {
      if (Math.abs(mtime - disk.mtime) > 0.001) return {error: "conflit", mtime: disk.mtime};
      disk = {text: next, mtime: disk.mtime + 1};
      return {mtime: disk.mtime};
    },
    getText: () => text,
    applyText: (next: string) => { text = next; },
    merge: () => null,
    conflictPolicy: "merge",
    onEvent: (event) => events.push(event),
  });
  await session.load();
  text = "local";
  session.markDirty();
  disk = {text: "agent", mtime: 2};
  assert.equal(await session.save(), false);
  assert.equal(text, "local", "le tampon n'est jamais remplacé");
  assert.equal(disk.text, "agent", "le premier ⌘S n'écrase pas l'agent");
  assert.equal(session.state.dirty, true);
  const conflict = events.find((event) => event.kind === "conflict");
  assert.ok(conflict, JSON.stringify(events.map((event) => event.kind)));
  assert.equal(conflict.snapshot.text, "agent", "la version disque est fournie pour l'historique");
  assert.equal(conflict.previousText, "base");
  assert.equal(events.some((event) => event.kind === "external-reload"), false);
  // Second ⌘S assumé : la version de l'utilisateur est gardée.
  assert.equal(await session.save(), true);
  assert.equal(disk.text, "local");
  assert.equal(session.state.dirty, false);
});

test("onDirtyChange reports each transition once", async () => {
  let text = "base";
  const transitions: boolean[] = [];
  const session = createDocumentSession({
    read: async () => ({text: "base", mtime: 1}),
    write: async () => ({mtime: 2}),
    getText: () => text,
    applyText: (next: string) => { text = next; },
    onDirtyChange: (dirty: boolean) => transitions.push(dirty),
  });
  await session.load();
  text = "x";
  session.markDirty();
  session.markDirty();
  assert.equal(await session.save(), true);
  assert.deepEqual(transitions, [true, false]);
});

test("a save that races with typing leaves the buffer dirty", async () => {
  let text = "base";
  const session = createDocumentSession({
    read: async () => ({text: "base", mtime: 1}),
    write: async () => { text = "typed during save"; return {mtime: 2}; },
    getText: () => text,
    applyText: (next: string) => { text = next; },
  });
  await session.load();
  text = "first";
  session.markDirty();
  assert.equal(await session.save(), true);
  assert.equal(session.state.baseline, "first");
  assert.equal(session.state.dirty, true, "la frappe pendant l'écriture reste à enregistrer");
});

test("stat short-circuit skips read when the mtime has not moved", async () => {
  let text = "base";
  let disk = {text: "base", mtime: 1};
  let reads = 0;
  let stats = 0;
  const session = createDocumentSession({
    read: async () => { reads += 1; return disk; },
    stat: async () => { stats += 1; return disk.mtime; },
    write: async () => ({mtime: 1}),
    getText: () => text,
    applyText: (next: string) => { text = next; },
    externalReload: "always",
  });
  await session.load();
  assert.equal(reads, 1);
  assert.equal(await session.pollOnce(), false);
  assert.equal(stats, 1);
  assert.equal(reads, 1, "read must not run when stat reports the same mtime");
  assert.equal(text, "base");
});

test("stat short-circuit falls through to read when the mtime has moved", async () => {
  let text = "base";
  let disk = {text: "base", mtime: 1};
  let reads = 0;
  const session = createDocumentSession({
    read: async () => { reads += 1; return disk; },
    stat: async () => disk.mtime,
    write: async () => ({mtime: 1}),
    getText: () => text,
    applyText: (next: string) => { text = next; },
    externalReload: "always",
  });
  await session.load();
  disk = {text: "agent", mtime: 2};
  assert.equal(await session.pollOnce(), true);
  assert.equal(reads, 2, "read must run once stat reports a moved mtime");
  assert.equal(text, "agent");
});

test("stat failure retries next tick and never falls through to a full read", async () => {
  let text = "base";
  let reads = 0;
  const session = createDocumentSession({
    read: async () => { reads += 1; return {text: "base", mtime: 1}; },
    stat: async () => { throw new Error("network down"); },
    write: async () => ({mtime: 1}),
    getText: () => text,
    applyText: (next: string) => { text = next; },
    externalReload: "always",
  });
  await session.load();
  assert.equal(reads, 1);
  assert.equal(await session.pollOnce(), false);
  assert.equal(reads, 1, "a failed stat must not fall through to read");
});

// Fusion à trois voies (2026-09-11) : « when-clean » ignorait les modifs de
// l'agent sur disque tant que le buffer était sale — et la sauvegarde
// (conflictPolicy reload) écrasait ensuite les retouches locales. Avec
// `merge`, la version disque s'applique sur le buffer sale ; les deux deltas
// survivent quand ils ne se chevauchent pas.
test("when-clean with merge applies a disk change onto a dirty buffer", async () => {
  let text = "a\nb\nc\n";
  let disk = {text: "a\nb\nc\n", mtime: 1};
  const events = [];
  const session = createDocumentSession({
    read: async () => disk,
    write: async () => ({mtime: 1}),
    getText: () => text,
    applyText: (next: string) => { text = next; },
    externalReload: "when-clean",
    merge: (base: string, local: string, remote: string) => {
      // fusion ligne à ligne minimale pour le test : delta disque = c→C
      if (base === "a\nb\nc\n" && remote === "a\nb\nC\n" && local.endsWith("c\n")) return local.slice(0, -2) + "C\n";
      return null;
    },
    onEvent: (event) => events.push(event),
  });
  await session.load();
  text = "A\nb\nc\n";
  session.markDirty();
  disk = {text: "a\nb\nC\n", mtime: 2};
  assert.equal(await session.pollOnce(), true);
  assert.equal(text, "A\nb\nC\n", "les deux deltas coexistent");
  assert.equal(session.state.dirty, true, "le buffer fusionné reste à sauvegarder");
  assert.equal(session.state.mtime, 2, "la sauvegarde suivante ne fera pas conflit");
  assert.equal(session.state.baseline, "a\nb\nC\n", "la base devient la version disque");
  const merged = events.find((event) => event.kind === "external-merge");
  assert.ok(merged, JSON.stringify(events.map((event) => event.kind)));
  assert.equal(merged.previousText, "A\nb\nc\n");
  assert.equal(merged.text, "A\nb\nC\n");
  assert.equal(merged.snapshot.text, "a\nb\nC\n");
});

test("when-clean with merge keeps the local buffer and reports a conflict once when the merge fails", async () => {
  let text = "a\nb\nc\n";
  let disk = {text: "a\nb\nc\n", mtime: 1};
  const events = [];
  const session = createDocumentSession({
    read: async () => disk,
    write: async () => ({mtime: 1}),
    getText: () => text,
    applyText: (next: string) => { text = next; },
    externalReload: "when-clean",
    merge: () => null,
    onEvent: (event) => events.push(event),
  });
  await session.load();
  text = "a\nb\nlocal\n";
  session.markDirty();
  disk = {text: "a\nb\nagent\n", mtime: 2};
  assert.equal(await session.pollOnce(), false);
  assert.equal(await session.pollOnce(), false);
  assert.equal(text, "a\nb\nlocal\n");
  assert.equal(session.state.mtime, 1, "le mtime connu reste celui de la base : la sauvegarde verra le conflit");
  const conflicts = events.filter((event) => event.kind === "conflict");
  assert.equal(conflicts.length, 1, "un seul avertissement par version disque");
  assert.equal(conflicts[0].mtime, 2);
  disk = {text: "a\nb\nagent 2\n", mtime: 3};
  assert.equal(await session.pollOnce(), false);
  assert.equal(events.filter((event) => event.kind === "conflict").length, 2, "nouvelle version disque : nouvel avertissement");
});

test("when-clean with merge still reloads a clean buffer as external-reload", async () => {
  let text = "base";
  let disk = {text: "base", mtime: 1};
  const events: any[] = [];
  const session = createDocumentSession({
    read: async () => disk,
    write: async () => ({mtime: 1}),
    getText: () => text,
    applyText: (next: string) => { text = next; },
    externalReload: "when-clean",
    merge: () => { throw new Error("ne doit pas être appelé sur un buffer propre"); },
    onEvent: (event) => events.push(event.kind),
  });
  await session.load();
  disk = {text: "agent", mtime: 2};
  assert.equal(await session.pollOnce(), true);
  assert.equal(text, "agent");
  assert.deepEqual(events, ["loaded", "external-reload"]);
});

// Audit 2026-10-18, problème 1 : le brouillon de secours revient comme tampon
// MODIFIÉ, jamais écrit dans le fichier.
test("planDraftRestore: no draft, or a draft equal to the disk, restores nothing", () => {
  const disk = {text: "disk", mtime: 5};
  assert.equal(planDraftRestore(null, disk).outcome, "none");
  assert.equal(planDraftRestore({text: "disk", base: "old", baseMtime: 1}, disk).outcome, "none");
});

test("planDraftRestore: a draft typed on the current disk version comes back as is", () => {
  const plan = planDraftRestore({text: "draft", base: "disk", baseMtime: 5}, {text: "disk", mtime: 5});
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), {outcome: "restored", text: "draft", base: "disk", baseMtime: 5});
});

test("planDraftRestore: a draft on an older version is merged when possible", () => {
  const merge = (base: string, local: string, remote: string) =>
    base === "a\nb\n" && local === "A\nb\n" && remote === "a\nB\n" ? "A\nB\n" : null;
  const plan = planDraftRestore({text: "A\nb\n", base: "a\nb\n", baseMtime: 1}, {text: "a\nB\n", mtime: 2}, merge);
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), {outcome: "merged", text: "A\nB\n", base: "a\nB\n", baseMtime: 2});
});

test("planDraftRestore: an overlapping change keeps the draft on its own base", () => {
  const plan = planDraftRestore({text: "local", base: "base", baseMtime: 1}, {text: "agent", mtime: 2}, () => null);
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), {outcome: "conflict", text: "local", base: "base", baseMtime: 1});
});

test("adoptDraft restores the draft as a dirty buffer without writing the file", async () => {
  let text = "";
  const writes: string[] = [];
  const transitions: boolean[] = [];
  const reasons: string[] = [];
  const session = createDocumentSession({
    read: async () => ({text: "disk", mtime: 5}),
    write: async (next: string) => { writes.push(next); return {mtime: 6}; },
    getText: () => text,
    applyText: (next: string, reason: string) => { text = next; reasons.push(reason); },
    onDirtyChange: (dirty: boolean) => transitions.push(dirty),
  });
  await session.load();
  assert.equal(session.adoptDraft({text: "draft", base: "disk", baseMtime: 5}), "restored");
  assert.equal(text, "draft");
  assert.deepEqual(reasons, ["load", "draft"]);
  assert.equal(session.state.dirty, true);
  assert.deepEqual(transitions, [true]);
  assert.deepEqual(writes, [], "rien n'est écrit sans ⌘S");
  assert.equal(await session.save(), true);
  assert.deepEqual(writes, ["draft"]);
});

test("adoptDraft in conflict keeps the stale base so the next save cannot overwrite silently", async () => {
  let text = "";
  let disk = {text: "agent", mtime: 2};
  const events: any[] = [];
  const session = createDocumentSession({
    read: async () => disk,
    write: async (next: string, mtime: number) => {
      if (Math.abs(mtime - disk.mtime) > 0.001) return {error: "conflit", mtime: disk.mtime};
      disk = {text: next, mtime: disk.mtime + 1};
      return {mtime: disk.mtime};
    },
    getText: () => text,
    applyText: (next: string) => { text = next; },
    merge: () => null,
    conflictPolicy: "merge",
    onEvent: (event) => events.push(event),
  });
  await session.load();
  assert.equal(session.adoptDraft({text: "local", base: "base", baseMtime: 1}), "conflict");
  assert.equal(text, "local");
  assert.equal(session.state.mtime, 1);
  assert.equal(await session.save(), false, "premier ⌘S : conflit signalé");
  assert.equal(disk.text, "agent");
  assert.equal(text, "local");
  assert.ok(events.some((event) => event.kind === "conflict" && event.snapshot?.text === "agent"));
});

// Un disque lent (réseau, iCloud, disque endormi) fait se croiser ⌘S, sonde et
// agent (2026-12-23). Le hasard complet : document_session_simulation.test.mts.

/** Fichier dont chaque réponse attend `answer()`. */
function slowDisk(start: string) {
  const disk = {text: start, mtime: 1};
  const held: (() => void)[] = [];
  const writes: string[] = [];
  let slow = false, lost = false;
  const reply = async <T,>(value: T): Promise<T> => {
    if (slow) await new Promise<void>((resolve) => held.push(resolve));
    if (lost) throw new Error("coupure");
    return value;
  };
  return {
    disk, writes,
    slow(on: boolean) { slow = on; },
    lost(on: boolean) { lost = on; },
    async answer() { held.shift()?.(); await settle(); },
    agent(text: string) { disk.text = text; disk.mtime++; },
    read: () => reply({...disk}),
    write: (text: string, mtime: number) => {
      if (mtime !== disk.mtime) return reply({error: "conflit", mtime: disk.mtime});
      writes.push(text);
      disk.text = text; disk.mtime++;
      return reply({mtime: disk.mtime});
    },
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Éditeur ouvert sur ce fichier ; la fusion rejoue une ligne changée. */
async function opened(file: ReturnType<typeof slowDisk>, more: Record<string, unknown> = {}) {
  const view = {text: "", busy: false};
  const events: any[] = [];
  const session = createDocumentSession({
    read: file.read, write: file.write,
    getText: () => view.text,
    applyText: (next: string) => { view.text = next; },
    busy: () => view.busy,
    merge: (base: string, local: string, remote: string) => {
      const [b, l, r] = [base, local, remote].map((text) => text.split("\n")) as [string[], string[], string[]];
      if (b.length !== r.length || b.length !== l.length) return null;
      if (b.some((line, i) => line !== r[i] && line !== l[i])) return null;
      return l.map((line, i) => b[i] === r[i] ? line : r[i]).join("\n");
    },
    conflictPolicy: "merge",
    onEvent: (event: any) => { events.push(event); },
    ...more,
  });
  await session.load();
  events.length = 0;
  return {
    view, session,
    type(text: string) { view.text = text; session.markDirty(); },
    kinds: () => events.map((event) => event.kind),
    events,
  };
}

test("two quick saves: the second waits, carries the latest text, and meets no conflict", async () => {
  const file = slowDisk("a\nb"), {session, type, kinds} = await opened(file);
  file.slow(true);
  type("A\nb");
  const first = session.save();
  type("A\nB");
  const second = session.save(), third = session.save();
  await file.answer();
  assert.equal(session.state.dirty, true, "ce qui s'est tapé pendant l'écriture reste à enregistrer");
  await file.answer();
  assert.deepEqual(await Promise.all([first, second, third]), [true, true, true]);
  assert.deepEqual(file.writes, ["A\nb", "A\nB"], "le troisième ⌘S partage la deuxième écriture");
  assert.deepEqual(kinds(), ["saved", "saved"]);
  assert.equal(session.state.dirty, false);
});

test("a second save with nothing new does not write the file again", async () => {
  const file = slowDisk("a"), {session, type} = await opened(file);
  file.slow(true);
  type("A");
  const saves = [session.save(), session.save()];
  await file.answer();
  assert.deepEqual(await Promise.all(saves), [true, true]);
  assert.deepEqual(file.writes, ["A"]);
});

test("the probe never mistakes our own save for the agent's", async () => {
  const file = slowDisk("a\nb"), {session, type, kinds, view} = await opened(file);
  file.slow(true);
  type("A\nb");
  const saving = session.save();
  type("A\nB");
  assert.equal(await session.pollOnce(), false, "le fichier porte déjà notre texte, sa réponse voyage encore");
  await file.answer();
  await saving;
  assert.deepEqual(kinds(), ["saved"]);
  assert.equal(view.text, "A\nB");
});

test("what a probe read before a save is dropped", async () => {
  const file = slowDisk("a\nb"), {session, type, kinds, view} = await opened(file);
  file.agent("a\nagent");
  file.slow(true);
  const probe = session.pollOnce();
  file.slow(false);
  type("A\nb");
  assert.equal(await session.save(), true);
  assert.equal(file.disk.text, "A\nagent");
  await file.answer();
  assert.equal(await probe, false);
  assert.equal(view.text, "A\nagent", "la vieille lecture n'efface pas « A »");
  assert.deepEqual(kinds(), ["external-merge", "saved"]);
});

test("nothing is compared before the file is read for the first time", async () => {
  const file = slowDisk("a"), events: any[] = [];
  let text = "";
  const session = createDocumentSession({
    read: file.read, write: file.write, getText: () => text,
    applyText: (next: string) => { text = next; }, onEvent: (event: any) => events.push(event.kind),
  });
  file.slow(true);
  const loading = session.load();
  assert.equal(await session.pollOnce(), false);
  assert.equal(await session.save(), false, "rien n'est ouvert, rien n'est à enregistrer");
  await file.answer();
  await loading;
  assert.deepEqual(events, ["loaded"]);
});

test("a save whose answer is lost is recognized on the disk", async () => {
  const file = slowDisk("a\nb"), {session, type, kinds, view} = await opened(file);
  file.lost(true);
  type("A\nb");
  assert.equal(await session.save(), false);
  assert.equal(session.state.dirty, true);
  file.lost(false);
  type("A\nB");
  assert.equal(await session.pollOnce(), false);
  assert.deepEqual(kinds(), ["error", "saved"]);
  assert.equal(view.text, "A\nB");
  assert.equal(session.state.dirty, true);
  assert.equal(await session.save(), true);
  assert.equal(file.disk.text, "A\nB");
});

test("a lost save the agent has written over is still ours", async () => {
  const file = slowDisk("un\ndeux\ntrois"), {session, type, events, view} = await opened(file);
  file.lost(true);
  type("un auteur\ndeux\ntrois");
  assert.equal(await session.save(), false);
  file.lost(false);
  file.agent("un auteur\ndeux\ntrois agent");
  type("un auteur\ndeux auteur\ntrois");
  assert.equal(await session.pollOnce(), true);
  assert.equal(view.text, "un auteur\ndeux auteur\ntrois agent");
  assert.deepEqual(events.map((event) => event.kind), ["error", "saved", "external-merge"]);
  assert.equal(session.state.baseline, file.disk.text);
});

test("replace writes the given text through the same queue, then shows it", async () => {
  const file = slowDisk("a\nb"), {session, type, kinds, view} = await opened(file);
  file.slow(true);
  type("A\nb");
  const saving = session.save(), replacing = session.replace("A\nrefusé");
  assert.equal(view.text, "A\nb");
  await file.answer();
  await file.answer();
  assert.deepEqual(await Promise.all([saving, replacing]), [true, true]);
  assert.equal(view.text, "A\nrefusé");
  assert.equal(file.disk.text, "A\nrefusé");
  assert.equal(session.state.dirty, false);
  assert.deepEqual(kinds(), ["saved"], "le diff journalise lui-même un refus");
});

test("replace changes nothing when the file has moved meanwhile", async () => {
  const file = slowDisk("a\nb"), {session, view} = await opened(file);
  file.agent("a\nagent");
  assert.equal(await session.replace("autre"), false);
  assert.equal(view.text, "a\nb");
  assert.equal(file.disk.text, "a\nagent");
});

test("a file deleted from the disk is said, and the next save creates it again", async () => {
  const file = slowDisk("a"), {session, type, events} = await opened(file);
  file.disk.mtime = 0;
  type("A");
  assert.equal(await session.save(), false);
  assert.match(events.at(-1).message, /n'existe plus/);
  assert.equal(await session.save(), true);
  assert.equal(file.disk.text, "A");
});

test("a Windows file keeps its line endings and still merges", async () => {
  const file = slowDisk("a\r\nb\r\nc"), {session, type, view} = await opened(file);
  assert.equal(view.text, "a\nb\nc");
  type("A\nb\nc");
  file.agent("a\r\nb\r\nagent");
  assert.equal(await session.save(), true);
  assert.equal(file.disk.text, "A\r\nb\r\nagent");
  assert.equal(session.state.dirty, false);
});

test("a file written again with the same text is not a change", async () => {
  const file = slowDisk("a\nb"), {session, type, events} = await opened(file);
  type("A\nb");
  file.agent("a\nb");
  assert.equal(await session.pollOnce(), false);
  assert.deepEqual(events, []);
  assert.equal(session.state.dirty, true);
  assert.equal(await session.save(), true, "la garde de la sauvegarde connaît la nouvelle date");
});

test("a change from the disk waits while the screen cannot move", async () => {
  const file = slowDisk("a\nb"), {session, view} = await opened(file);
  file.agent("a\nagent");
  file.slow(true);
  const probe = session.pollOnce();
  view.busy = true;
  await file.answer();
  assert.equal(await probe, false, "la vieille version s'est affichée pendant la lecture");
  assert.equal(view.text, "a\nb");
  file.slow(false);
  assert.equal(await session.pollOnce(), false);
  view.busy = false;
  assert.equal(await session.pollOnce(), true);
  assert.equal(view.text, "a\nagent");
});

test("a conflict found by the probe enters the history once", async () => {
  const file = slowDisk("a"), {session, type, events} = await opened(file);
  type("auteur");
  file.agent("agent");
  await session.pollOnce();
  await session.pollOnce();
  assert.equal(await session.save(), false);
  assert.deepEqual(events.map((event) => [event.kind, event.snapshot?.text]), [["conflict", "agent"], ["conflict", undefined]]);
  assert.equal(await session.save(), true, "un second ⌘S garde le texte de l'auteur");
  assert.equal(file.disk.text, "auteur");
});

test("words typed before the draft arrives join it", async () => {
  const file = slowDisk("un\ndeux"), {session, type, view} = await opened(file);
  type("un tapé\ndeux");
  assert.equal(session.adoptDraft({text: "un\ndeux brouillon", base: "un\ndeux", baseMtime: 1}), "restored");
  assert.equal(view.text, "un tapé\ndeux brouillon");
  assert.equal(session.state.dirty, true);
});

test("un conflit à date identique conserve le tampon et exige la révision relue au prochain enregistrement", async () => {
  let text = "";
  let disk = {text: "base", mtime: 7, revision: "r1"};
  const revisions: string[] = [];
  const session = createDocumentSession({
    read: async () => disk,
    write: async (_next: string, mtime: number, revision: string) => {
      revisions.push(revision);
      return revision !== disk.revision ? {error: "conflit", mtime} : {mtime, revision: "r3"};
    },
    getText: () => text,
    applyText: (next: string) => { text = next; },
  });
  await session.load();
  text = "local";
  session.markDirty();
  disk = {text: "agent", mtime: 7, revision: "r2"};
  assert.equal(await session.save(), false);
  assert.equal(text, "local");
  assert.equal(session.state.dirty, true);
  assert.equal(await session.save(), true);
  assert.deepEqual(revisions, ["r1", "r2"]);
  assert.equal(session.state.revision, "r3");
});

for (const conflictPolicy of ["merge", "keep-local"]) {
  test(`un double enregistrement avant la réponse au conflit n'autorise pas l'écrasement (${conflictPolicy})`, async () => {
    let text = "";
    let disk = {text: "base", mtime: 1, revision: "r1"};
    const writes: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const session = createDocumentSession({
      conflictPolicy,
      read: async () => ({...disk}),
      getText: () => text,
      applyText: (next: string) => { text = next; },
      merge: () => null,
      write: async (next: string, _mtime: number, revision: string) => {
        writes.push(revision);
        await held;
        if (revision !== disk.revision) return {error: "conflit", mtime: disk.mtime};
        disk = {text: next, mtime: 2, revision: "r3"};
        return disk;
      },
    });
    await session.load();
    disk = {text: "agent", mtime: 1, revision: "r2"};
    text = "local";
    session.markDirty();
    const pending = [session.save(), session.save(), session.replace("autre")];
    release();
    assert.deepEqual(await Promise.all(pending), [false, false, false]);
    assert.deepEqual(writes, ["r1"]);
    assert.equal(disk.text, "agent");
    assert.equal(text, "local");
    assert.equal(session.state.dirty, true);
    assert.equal(await session.save(), true, "un nouvel enregistrement après le conflit reste possible");
    assert.deepEqual(writes, ["r1", "r2"]);
    assert.equal(disk.text, "local");
  });
}

test("une frappe pendant le remplacement reste à l'écran et à enregistrer", async () => {
  const file = slowDisk("base");
  const {session, type, view} = await opened(file);
  file.slow(true);
  const pending = session.replace("remplacement");
  type("frappe");
  await file.answer();
  assert.equal(await pending, false);
  assert.equal(file.disk.text, "remplacement");
  assert.equal(view.text, "frappe");
  assert.equal(session.state.baseline, "remplacement");
  assert.equal(session.state.dirty, true);
});

test("le BOM est hors du texte sélectionnable, y compris après conflit et restauration d'une version", async () => {
  const file = slowDisk("\uFEFFun\r\ndeux\r\n");
  const {session, view, type, events} = await opened(file);
  assert.equal(view.text, "un\ndeux\n");
  assert.equal(session.state.baseline, view.text);
  type("premier\ndeux\n");
  file.agent("\uFEFFun\r\nsecond\r\n");
  assert.equal(await session.save(), true);
  assert.equal(view.text, "premier\nsecond\n");
  assert.equal(file.disk.text, "\uFEFFpremier\r\nsecond\r\n");
  assert.equal(events.at(-1).snapshot.text, view.text);
  assert.equal(await session.replace("\uFEFFancien\r\ntexte\r\n"), true);
  assert.equal(file.disk.text, "\uFEFFancien\r\ntexte\r\n");
  assert.equal(view.text, "ancien\ntexte\n");
});

test("un brouillon avec ou sans l'ancien BOM est restauré sans le doubler", async () => {
  for (const prefix of ["", "\uFEFF"]) {
    const file = slowDisk("\uFEFFa\r\nb");
    const {session, view} = await opened(file);
    assert.equal(session.adoptDraft({text: prefix + "local\nb", base: prefix + "a\r\nb", baseMtime: 1}), "restored");
    assert.equal(view.text, "local\nb");
    assert.equal(file.writes.length, 0);
    assert.equal(await session.save(), true);
    assert.equal(file.disk.text, "\uFEFFlocal\r\nb");
  }
});

test("un brouillon en conflit garde la protection du disque et reprend son format après confirmation", async () => {
  const file = slowDisk("\uFEFFagent\r\nb");
  file.agent(file.disk.text);
  const {session, view} = await opened(file);
  assert.equal(session.adoptDraft({text: "local\nb", base: "\uFEFFa\nb", baseMtime: 1}), "conflict");
  assert.equal(await session.save(), false);
  assert.equal(view.text, "local\nb");
  assert.equal(file.disk.text, "\uFEFFagent\r\nb");
  assert.equal(await session.save(), true);
  assert.equal(file.disk.text, "\uFEFFlocal\r\nb");
});

test("le format d'une sonde obsolète ne contamine pas l'enregistrement suivant", async () => {
  const file = slowDisk("\uFEFFa\r\nb");
  const {session, type} = await opened(file);
  file.slow(true);
  file.agent("sonde\nLF");
  const probe = session.pollOnce();
  file.slow(false);
  file.agent("\uFEFFa\r\nb");
  type("A\nb");
  assert.equal(await session.save(), true);
  await file.answer();
  assert.equal(await probe, false);
  type("A\nB");
  assert.equal(await session.save(), true);
  assert.equal(file.disk.text, "\uFEFFA\r\nB");
  file.agent("A\nB");
  assert.equal(await session.pollOnce(), false, "changement de format seul");
  type("A\nC");
  assert.equal(await session.save(), true);
  assert.equal(file.disk.text, "A\nC");
});

test("les séparateurs mixtes et les retours chariot isolés restent en place", async () => {
  for (const source of ["a\r\nb\nc\rd", "a\rb\rc\r", "a\n\uFEFF\n"]) {
    const file = slowDisk(source);
    const {session, view, type} = await opened(file);
    type(view.text.replace("a", "A"));
    assert.equal(await session.save(), true);
    assert.equal(file.disk.text, source.replace("a", "A"));
  }
});

test("une lecture refusée interdit l'enregistrement et la restauration d'une ancienne version", async () => {
  const file = slowDisk("intact");
  const session = createDocumentSession({
    read: async () => { throw new Error("non UTF-8"); },
    write: file.write, getText: () => "", applyText: () => assert.fail("lecture refusée"),
  });
  await assert.rejects(session.load(), /non UTF-8/);
  assert.equal(await session.save(), false);
  assert.equal(await session.replace("ancienne version"), false);
  assert.equal(session.adoptDraft({text: "local", base: "a", baseMtime: 1}), "none");
  assert.deepEqual(file.writes, []);
});

test("une fusion externe renouvelle la base du brouillon sans fausse transition", async () => {
  let disk = {text: "a\nb", mtime: 1}, text = "";
  const transitions: boolean[] = [], bases: string[] = [];
  const session = createDocumentSession({
    read: async () => disk,
    write: async () => { throw new Error("écriture inattendue"); },
    getText: () => text, applyText: (next: string) => { text = next; },
    merge: () => "local\nagent",
    onDirtyChange: (dirty: boolean) => transitions.push(dirty),
    onDraftBaseChange: () => bases.push(session.state.baseline),
  });
  await session.load();
  text = "local\nb";
  session.markDirty();
  disk = {text: "a\nagent", mtime: 2};
  assert.equal(await session.pollOnce(), true);
  assert.deepEqual(transitions, [true]);
  assert.deepEqual(bases, ["a\nagent"]);
  assert.equal(text, "local\nagent");
});

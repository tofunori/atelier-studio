// Brouillon de secours des éditeurs (audit 2026-10-18, problème 1) : le
// gardien écrit le tampon modifié sur le serveur galerie, l'efface quand le
// tampon redevient propre, publie l'état « modifié » à l'app hôte et obéit à
// ses demandes (abandon, écriture immédiate) — jamais d'écriture du fichier.
import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";

const bundle = await readFile(new URL("../../assets/studio_core.bundle.js", import.meta.url), "utf8");
const context = vm.createContext({console, TextEncoder});
vm.runInContext(bundle, context);
const {createDraftKeeper, createDocumentSession} = context.AtelierStudioCore;

type Request = {url: string; init?: {method?: string; body?: string; keepalive?: boolean; headers?: Record<string, string>; cache?: string}};

function harness(options: {standalone?: boolean; draft?: unknown} = {}) {
  const listeners = new Map<string, Array<(event: any) => void>>();
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const parent = {};
  const win: any = {
    setTimeout: (fn: () => void) => { const id = nextTimer++; timers.set(id, fn); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
    addEventListener: (type: string, fn: (event: any) => void) => {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
  };
  win.self = win;
  win.top = options.standalone ? win : parent;
  win.parent = options.standalone ? win : parent;
  const requests: Request[] = [];
  const posted: any[] = [], ready: any[] = [];
  const postToHost = (payload: any) => {
    (payload.type === "atelier-editor-ready" ? ready : posted).push(payload);
  };
  const fetchImpl = async (url: string, init?: Request["init"]) => {
    requests.push({url, init});
    const body = url.startsWith("/draft?")
      ? {ok: true, draft: options.draft ?? null, revision: options.draft ? "restored" : ""}
      : {ok: true, revision: JSON.parse(init!.body!).clear ? "" : "written"};
    return {ok: true, json: async () => body};
  };
  const fire = (type: string, event: any = {}) => {
    for (const fn of listeners.get(type) ?? []) fn(event);
  };
  const runTimers = () => {
    const pending = [...timers.values()];
    timers.clear();
    for (const fn of pending) fn();
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return {win, parent, requests, postToHost, posted, ready, fetchImpl, fire, runTimers, settle, timers};
}

function bodies(requests: Request[]) {
  return requests.filter((request) => request.init?.method === "POST").map((request) => JSON.parse(request.init!.body!));
}

test("un chapitre n'envoie la base qu'après une modification de celle-ci ou un refus explicite", async () => {
  const h = harness();
  const chapter = "Étude de cas. \r\n".repeat(2500);
  let base = chapter, text = chapter + "A", status = 200;
  const sent: any[] = [];
  const keeper = createDraftKeeper({
    path: "/p/chapitre.tex", window: h.win, isDirty: () => true,
    getText: () => text, getBase: () => ({text: base, mtime: 1, revision: "disque"}),
    fetchImpl: async (_url: string, init: Request["init"]) => {
      sent.push(JSON.parse(init!.body!));
      if (status !== 200) {
        const denied = status;
        status = 200;
        text += "entre-temps";
        keeper.noteChange();
        return {ok: false, status: denied};
      }
      return {ok: true, json: async () => ({ok: true, revision: "v" + sent.length, reuseBase: true})};
    },
  });
  keeper.setDirty(true);
  assert.equal((await keeper.flush()).ok, true);
  assert.equal(sent[0].base, chapter);
  text += "B";
  keeper.noteChange();
  assert.equal((await keeper.flush()).ok, true);
  assert.deepEqual(sent[1].base, {fromDraft: "v1"});
  assert.ok(JSON.stringify(sent[1]).length < JSON.stringify(sent[0]).length * 0.52);
  text += "C";
  keeper.noteChange();
  status = 412;
  assert.equal((await keeper.flush()).ok, false, "l'accusé ne valide pas la frappe suivante");
  assert.deepEqual(sent[2].base, {fromDraft: "v2"});
  assert.deepEqual(sent[3], {...sent[2], base: chapter});
  text += "D";
  keeper.noteChange();
  status = 409;
  assert.equal((await keeper.flush()).ok, false);
  assert.equal(sent.length, 5, "aucune nouvelle tentative après un conflit");
  base += "autre base";
  keeper.noteChange();
  assert.equal((await keeper.flush()).ok, true);
  assert.equal(sent[5].base, base);
  text += "E";
  keeper.noteChange();
  h.fire("pagehide");
  assert.equal(sent[6].base, base, "la sortie n'a pas de seconde chance");
});

test("sans capacité annoncée, un ancien serveur reçoit les deux textes complets", async () => {
  const h = harness();
  const base = "a".repeat(100_000);
  const keeper = createDraftKeeper({
    path: "/p/ancien.tex", window: h.win, isDirty: () => true, fetchImpl: h.fetchImpl,
    getText: () => base + "b", getBase: () => ({text: base, mtime: 4}),
  });
  for (let i = 0; i < 2; i++) {
    keeper.noteChange();
    assert.equal((await keeper.flush()).ok, true);
  }
  assert.deepEqual(bodies(h.requests).map(r => r.base), [base, base]);
});

test("le gardien annonce sa disponibilité avant la première frappe et répond à un hôte tardif", () => {
  for (const [path, standalone] of [["/p/a.tex", false], [null, false], ["/p/a.tex", true]] as const) {
    const h = harness({standalone});
    createDraftKeeper({
      path, getText: () => "base", getBase: () => ({text: "base", mtime: 0}),
      isDirty: () => false, postToHost: h.postToHost, fetchImpl: h.fetchImpl, window: h.win,
    });
    const ready = path && !standalone ? [{type: "atelier-editor-ready", path}] : [];
    h.fire("message", {source: {}, data: {type: "atelier-query-editor"}});
    assert.deepEqual(JSON.parse(JSON.stringify(h.ready)), ready);
    h.fire("message", {source: h.parent, data: {type: "atelier-query-editor"}});
    assert.deepEqual(JSON.parse(JSON.stringify(h.ready)), [...ready, ...ready]);
    assert.deepEqual(h.posted, []);
    assert.deepEqual(h.requests, []);
  }
});

test("a dirty buffer is written as a draft after the delay, never more than once per delay", async () => {
  const h = harness();
  let text = "base";
  let dirty = false;
  const keeper = createDraftKeeper({
    path: "/p/a.tex", getText: () => text, getBase: () => ({text: "base", mtime: 7}),
    isDirty: () => dirty, postToHost: h.postToHost,
    fetchImpl: h.fetchImpl, window: h.win, delayMs: 1000,
  });
  text = "typed"; dirty = true;
  keeper.setDirty(true);
  keeper.noteChange();
  keeper.noteChange();
  assert.equal(h.timers.size, 1, "une seule écriture programmée pendant la frappe");
  h.runTimers();
  await h.settle();
  assert.deepEqual(JSON.parse(JSON.stringify(bodies(h.requests))), [{path: "/p/a.tex", text: "typed", base: "base", baseMtime: 7, revision: ""}]);
  assert.deepEqual(JSON.parse(JSON.stringify(h.posted)), [{type: "atelier-dirty", dirty: true, path: "/p/a.tex"}]);
});

test("returning to a clean buffer clears the draft and tells the host", async () => {
  const h = harness();
  let dirty = true;
  const keeper = createDraftKeeper({
    path: "/p/a.tex", getText: () => "typed", getBase: () => ({text: "base", mtime: 7}),
    isDirty: () => dirty, postToHost: h.postToHost,
    fetchImpl: h.fetchImpl, window: h.win,
  });
  keeper.setDirty(true);
  h.runTimers();
  await h.settle();
  dirty = false;
  keeper.setDirty(false);
  await h.settle();
  await h.settle();
  const sent = JSON.parse(JSON.stringify(bodies(h.requests)));
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], {path: "/p/a.tex", clear: true, revision: "written"});
  assert.deepEqual(JSON.parse(JSON.stringify(h.posted.map((payload) => payload.dirty))), [true, false]);
});

test("saving while the first draft is still on its way clears it once it has landed", async () => {
  const h = harness();
  let dirty = true;
  let land = () => {};
  const slow = async (url: string, init?: Request["init"]) => {
    const answer = await h.fetchImpl(url, init);
    if (!JSON.parse(init!.body!).clear) await new Promise<void>((resolve) => { land = resolve; });
    return answer;
  };
  const keeper = createDraftKeeper({
    path: "/p/a.svg", getText: () => "typed", getBase: () => ({text: null, mtime: 7}),
    isDirty: () => dirty, fetchImpl: slow, window: h.win,
  });
  keeper.setDirty(true);
  h.runTimers();
  await h.settle();
  dirty = false;
  keeper.setDirty(false);
  await h.settle();
  assert.equal(bodies(h.requests).length, 1, "l’effacement attend son tour");
  land();
  await h.settle();
  await h.settle();
  assert.deepEqual(bodies(h.requests)[1], {path: "/p/a.svg", clear: true, revision: "written"},
    "sinon le brouillon périmé reviendrait à la prochaine ouverture");
});

test("pagehide ordonne la nouvelle frappe après le POST encore sans réponse de cette vue", async () => {
  const h = harness();
  const editor = "00000000-0000-4000-8000-000000000001";
  h.win.crypto = {randomUUID: () => editor};
  let text = "A";
  let land = () => {};
  const keeper = createDraftKeeper({
    path: "/p/a.tex", window: h.win,
    getText: () => text, getBase: () => ({text: "", mtime: 1}), isDirty: () => true,
    fetchImpl: async (url: string, init?: Request["init"]) => {
      const reply = await h.fetchImpl(url, init);
      if (h.requests.length === 1) await new Promise<void>(resolve => { land = resolve; });
      return reply;
    },
  });
  keeper.noteChange();
  h.runTimers();
  await h.settle();
  // Une sortie avec le même texte réutilise le reçu du POST en vol.
  h.fire("pagehide");
  text += "B";
  keeper.noteChange();
  h.fire("pagehide");
  land();
  await h.settle();
  const [first, same, next] = bodies(h.requests);
  assert.deepEqual(first, same);
  assert.equal(first.write.editor, editor);
  assert.ok(first.write.sequence > 0);
  assert.deepEqual(next.write, {editor, sequence: first.write.sequence + 1});
  assert.equal(next.revision, first.revision);
  assert.equal(next.text, "AB");
  assert.equal(next.afterClear, undefined);
});

const exitEditor = "00000000-0000-4000-8000-000000000012";
const exitDocument = "/p/reprise.tex";
function afterPageHide(blocked = false) {
  const values = new Map<string, string>();
  const tab = () => {
    const h = harness();
    h.win.crypto = {randomUUID: () => exitEditor};
    const storage = {
      setItem: (k: string, v: string) => values.set(k, v),
      getItem: (k: string) => values.get(k) ?? null,
      removeItem: (k: string) => values.delete(k),
    };
    Object.defineProperty(h.win, "sessionStorage", {get() {
      if (blocked) throw new Error("storage denied");
      return storage;
    }});
    return h;
  };
  const leave = (path = exitDocument, text = "après") => {
    const h = tab();
    const keeper = createDraftKeeper({
      path, window: h.win, isDirty: () => true, fetchImpl: h.fetchImpl,
      getText: () => text, getBase: () => ({text: "avant", mtime: 3}),
    });
    keeper.noteChange();
    h.fire("pagehide");
    assert.equal(h.requests.length, 1);
    return h.requests[0]!.init!;
  };
  return {tab, leave, values};
}

test("la lecture qui devance pagehide attend le bon reçu, même à longueur de texte égale", async () => {
  const {tab, leave, values} = afterPageHide();
  const request = leave();
  const order = JSON.parse(request.body!).write;
  assert.equal(values.size, 1);
  assert.doesNotMatch([...values.values()].join(""), /avant|après/);
  const h = tab(), adopted: string[] = [];
  const keeper = createDraftKeeper({
    path: exitDocument, window: h.win, isDirty: () => false,
    fetchImpl: async (url: string, init: Request["init"]) => {
      h.requests.push({url, init});
      const latest = h.requests.length === 2;
      return {ok: true, json: async () => ({ok: true, revision: latest ? "new" : "old",
        draft: {text: latest ? "après" : "avant"}, writeMatched: latest})};
    },
  });
  const pending = keeper.restore((draft: any) => { adopted.push(draft.text); return "restored"; });
  await h.settle();
  assert.deepEqual(adopted, []);
  assert.equal(h.timers.size, 1);
  h.runTimers();
  assert.equal((await pending).outcome, "restored");
  assert.deepEqual(adopted, ["après"]);
  assert.equal(h.requests.length, 2);
  for (const {url, init} of h.requests) {
    assert.equal(url, "/draft?path=%2Fp%2Freprise.tex");
    assert.equal(init?.cache, "no-store");
    assert.equal(init?.headers?.["X-Atelier-Draft-Write"], `${exitEditor}/${order.sequence}`);
  }
  assert.equal(values.size, 0);
  assert.equal(h.timers.size, 0);
});

test("une autre version n'est ni effacée ni écrasée après les relectures bornées", async () => {
  const {tab, leave} = afterPageHide();
  leave();
  const h = tab(), failures: string[] = [], adopted: string[] = [];
  const keeper = createDraftKeeper({
    path: exitDocument, window: h.win, isDirty: () => false,
    onFailure: (message: string) => failures.push(message),
    fetchImpl: async (url: string, init: Request["init"]) => {
      h.requests.push({url, init});
      return {ok: true, json: async () => ({ok: true, revision: "ailleurs",
        draft: {text: "autre fenêtre"}, writeMatched: false})};
    },
  });
  const pending = keeper.restore((draft: any) => { adopted.push(draft.text); return "none"; });
  for (let i = 0; i < 5; i++) { await h.settle(); h.runTimers(); }
  await pending;
  await h.settle();
  assert.deepEqual(adopted, ["autre fenêtre"]);
  assert.equal(failures.length, 1);
  assert.equal(h.requests.length, 5);
  assert.deepEqual(bodies(h.requests), []);
  assert.equal(h.timers.size, 0);
});

test("la confirmation d'une frappe locale pendant l'attente interrompt la reprise distante", async () => {
  const {tab, leave} = afterPageHide();
  leave();
  const h = tab();
  const keeper = createDraftKeeper({
    path: exitDocument, window: h.win, isDirty: () => true,
    getText: () => "local", getBase: () => ({text: "avant", mtime: 3}),
    fetchImpl: async (url: string, init: Request["init"]) => {
      if (init?.method === "POST") return h.fetchImpl(url, init);
      h.requests.push({url, init});
      return {ok: true, json: async () => ({ok: true, revision: "", draft: null, writeMatched: false})};
    },
  });
  const pending = keeper.restore(() => assert.fail("le texte local doit rester à l'écran"));
  await h.settle();
  keeper.noteChange();
  assert.ok((await keeper.flush()).ok);
  h.runTimers();
  assert.equal((await pending).outcome, "none");
  assert.equal(h.requests.length, 2);
  assert.deepEqual(bodies(h.requests).map(r => r.text), ["local"]);
});

test("un reçu est limité à sa vue, à son document et aux dernières sorties récentes", async () => {
  for (const scenario of ["refus", "volumineux", "ancien serveur", "autre document", "périmé", "plafond"]) {
    const {tab, leave, values} = afterPageHide(scenario === "refus");
    const request = leave(exitDocument, scenario === "volumineux" ? "a".repeat(65_000) : undefined);
    assert.equal(request.keepalive, scenario !== "volumineux");
    if (scenario === "plafond") {
      for (let i = 0; i < 9; i++) leave(`/p/${i}.md`);
      assert.equal(JSON.parse([...values.values()][0]!).length, 8);
    }
    if (scenario === "périmé") {
      for (const [key, raw] of values) values.set(key, JSON.stringify([{...JSON.parse(raw)[0], time: Date.now() - 60_000}]));
    }
    const h = tab();
    const keeper = createDraftKeeper({
      path: scenario === "autre document" ? "/p/autre.tex" : exitDocument,
      window: h.win, isDirty: () => false, fetchImpl: h.fetchImpl,
    });
    await keeper.restore(() => "none");
    assert.equal(h.requests.length, 1, scenario);
    assert.equal(!!h.requests[0]?.init?.headers?.["X-Atelier-Draft-Write"], scenario === "ancien serveur", scenario);
    assert.equal(h.timers.size, 0);
  }
});

test("pagehide sends the last draft with keepalive", async () => {
  const h = harness();
  const keeper = createDraftKeeper({
    path: "/p/a.tex", getText: () => "last words", getBase: () => ({text: "base", mtime: 7}),
    isDirty: () => true, fetchImpl: h.fetchImpl, window: h.win,
  });
  keeper.noteChange();
  h.fire("pagehide");
  await h.settle();
  assert.equal(h.timers.size, 0, "l'écriture programmée est remplacée par l'envoi de sortie");
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].init?.keepalive, true);
  assert.equal(JSON.parse(h.requests[0].init!.body!).text, "last words");
});

test("pagehide compares UTF-8 bytes against the keepalive quota", async () => {
  for (const [letter, keepalive] of [["a", true], ["文", false]] as const) {
    const h = harness();
    const text = letter.repeat(25_000);
    const keeper = createDraftKeeper({
      path: "/p/a.tex", getText: () => text, getBase: () => ({text: "base", mtime: 7}),
      isDirty: () => true, fetchImpl: h.fetchImpl, window: h.win,
    });
    keeper.noteChange();
    h.fire("pagehide");
    await h.settle();
    assert.equal(h.requests[0].init?.keepalive, keepalive);
    assert.equal(bodies(h.requests)[0].text, text);
  }
});

test("the host can discard the draft (close without saving) and is acknowledged", async () => {
  const h = harness();
  const keeper = createDraftKeeper({
    path: "/p/a.tex", getText: () => "typed", getBase: () => ({text: "base", mtime: 7}),
    isDirty: () => true, postToHost: h.postToHost,
    fetchImpl: h.fetchImpl, window: h.win,
  });
  keeper.setDirty(true);
  h.fire("message", {source: {}, data: {type: "atelier-discard-draft"}});
  await h.settle();
  assert.equal(h.requests.length, 0, "seule la fenêtre parente est obéie");
  h.fire("message", {source: h.parent, data: {type: "atelier-discard-draft"}});
  await h.settle();
  await h.settle();
  assert.deepEqual(JSON.parse(JSON.stringify(bodies(h.requests))), [{path: "/p/a.tex", clear: true, revision: ""}]);
  assert.ok(h.posted.some((payload) => payload.type === "atelier-draft-discarded"));
  h.runTimers();
  h.fire("pagehide");
  await h.settle();
  assert.equal(h.requests.length, 1, "plus aucun brouillon après l'abandon");
});

test("the host can save the document, and hears the truth about it", async () => {
  for (const [label, save, stillDirty, ok] of [
    ["saved", async () => true, false, true],
    ["refused", async () => false, true, false],
    ["typed meanwhile", async () => true, true, false],
    ["failed", async () => { throw new Error("disque plein"); }, true, false],
    ["cannot save", undefined, true, false],
  ] as const) {
    const h = harness();
    createDraftKeeper({
      path: "/p/a.tex", getText: () => "typed", getBase: () => ({text: "base", mtime: 7}),
      isDirty: () => stillDirty, save, postToHost: h.postToHost,
      fetchImpl: h.fetchImpl, window: h.win,
    });
    h.fire("message", {source: {}, data: {type: "atelier-save-document"}});
    await h.settle();
    assert.equal(h.posted.length, 0, "seule la fenêtre parente est obéie");
    h.fire("message", {source: h.parent, data: {type: "atelier-save-document"}});
    await h.settle();
    assert.deepEqual(JSON.parse(JSON.stringify(h.posted)), [{type: "atelier-document-saved", path: "/p/a.tex", ok}], label);
  }
});

test("the host can ask for an immediate write before reloading the frame", async () => {
  const h = harness();
  const keeper = createDraftKeeper({
    path: "/p/a.tex", getText: () => "typed", getBase: () => ({text: "base", mtime: 7}),
    isDirty: () => true, postToHost: h.postToHost,
    fetchImpl: h.fetchImpl, window: h.win,
  });
  keeper.noteChange();
  h.fire("message", {source: h.parent, data: {type: "atelier-flush-draft"}});
  await h.settle();
  await h.settle();
  assert.equal(h.timers.size, 0);
  assert.equal(bodies(h.requests)[0].text, "typed");
  assert.ok(h.posted.some((payload) => payload.type === "atelier-draft-flushed"));
});

test("restore hands the server draft to the session, which keeps it dirty and unsaved", async () => {
  const h = harness({draft: {text: "draft", base: "disk", baseMtime: 5, savedAt: 1700000000}});
  let text = "";
  const writes: string[] = [];
  const session = createDocumentSession({
    read: async () => ({text: "disk", mtime: 5}),
    write: async (next: string) => { writes.push(next); return {mtime: 6}; },
    getText: () => text,
    applyText: (next: string) => { text = next; },
  });
  const keeper = createDraftKeeper({
    path: "/p/a.tex", getText: () => text, getBase: () => ({text: session.state.baseline, mtime: session.state.mtime}),
    isDirty: () => session.state.dirty, postToHost: h.postToHost,
    fetchImpl: h.fetchImpl, window: h.win,
  });
  await session.load();
  const result = await keeper.restore((draft: any) => session.adoptDraft(draft));
  assert.equal(result.outcome, "restored");
  assert.equal(result.savedAt, 1700000000);
  assert.equal(text, "draft");
  assert.equal(session.state.dirty, true);
  assert.deepEqual(writes, []);
  assert.equal(h.requests[0].url, "/draft?path=%2Fp%2Fa.tex");
  assert.deepEqual(JSON.parse(JSON.stringify(h.posted)), [{type: "atelier-dirty", dirty: true, path: "/p/a.tex"}]);
});

test("a stale draft identical to the disk is cleared on restore", async () => {
  const h = harness({draft: {text: "disk", base: "older", baseMtime: 1}});
  const keeper = createDraftKeeper({
    path: "/p/a.tex", getText: () => "disk", getBase: () => ({text: "disk", mtime: 5}),
    isDirty: () => false, postToHost: h.postToHost,
    fetchImpl: h.fetchImpl, window: h.win,
  });
  const result = await keeper.restore(() => "none");
  await h.settle();
  await h.settle();
  assert.equal(result.outcome, "none");
  assert.deepEqual(JSON.parse(JSON.stringify(bodies(h.requests))), [{path: "/p/a.tex", clear: true, revision: "restored"}]);
  assert.deepEqual(JSON.parse(JSON.stringify(h.posted)), [{type: "atelier-dirty", dirty: false, path: "/p/a.tex"}]);
});

test("a standalone page asks the browser before leaving a dirty buffer, an embedded one does not", () => {
  for (const standalone of [true, false]) {
    const h = harness({standalone});
    createDraftKeeper({
      path: "/p/a.tex", getText: () => "typed", getBase: () => ({text: "base", mtime: 7}),
      isDirty: () => true, fetchImpl: h.fetchImpl, window: h.win,
    });
    let prevented = false;
    h.fire("beforeunload", {preventDefault: () => { prevented = true; }});
    assert.equal(prevented, standalone);
  }
});

test("pas d'accusé positif après refus, réponse incomplète ou panne du serveur", async () => {
  for (const failure of [413, 409, 500, 200, 0]) {
    const h = harness();
    const errors: string[] = [];
    const keeper = createDraftKeeper({
      path: "/p/a.tex", getText: () => "typed", getBase: () => ({text: "base", mtime: 7}),
      isDirty: () => true, postToHost: h.postToHost,
      onFailure: (message: string) => errors.push(message), window: h.win,
      fetchImpl: async () => {
        if (!failure) throw new Error("network");
        return {ok: failure === 200, status: failure, json: async () => ({ok: true})};
      },
    });
    keeper.setDirty(true);
    for (const action of ["flush", "discard"]) {
      h.fire("message", {source: h.parent, data: {type: `atelier-${action}-draft`, requestId: action}});
      await h.settle();
      const response = h.posted.at(-1);
      assert.equal(response.requestId, action);
      assert.equal(response.ok, false);
      if (failure === 413) assert.match(errors.at(-1)!, /413/);
    }
    keeper.noteChange();
    assert.equal(h.timers.size, 1, "la sauvegarde automatique reprend après un abandon refusé");
  }
});

test("la révision du brouillon protège l'écriture et l'effacement, même en cas de frappe pendant le trajet", async () => {
  const h = harness({draft: {text: "draft", base: "disk"}});
  let text = "draft";
  let land = () => {};
  const keeper = createDraftKeeper({
    path: "/p/a.tex", getText: () => text, getBase: () => ({text: "disk", mtime: 7, revision: "file"}),
    isDirty: () => true, window: h.win,
    fetchImpl: async (url: string, init?: Request["init"]) => {
      const result = await h.fetchImpl(url, init);
      if (bodies(h.requests).length === 1) await new Promise<void>((resolve) => { land = resolve; });
      return result;
    },
  });
  await keeper.restore(() => "restored");
  const pending = keeper.flush();
  await h.settle();
  text = "typed";
  keeper.noteChange();
  land();
  assert.equal((await pending).ok, false);
  assert.equal((await keeper.flush()).ok, true);
  h.fire("pagehide");
  assert.equal(bodies(h.requests).length, 2, "aucun doublon après confirmation");
  assert.equal((await keeper.discard()).ok, true);
  assert.deepEqual(bodies(h.requests).map(({revision}) => revision), ["restored", "written", "written"]);
  assert.equal(bodies(h.requests)[1].baseRevision, "file");
  assert.equal(bodies(h.requests)[1].text, "typed");
});

test("une frappe incompatible pendant la restauration préserve la copie locale et le brouillon distant", async () => {
  const h = harness({draft: {text: "distant", base: "disk", baseMtime: 7}});
  let text = "";
  const session = createDocumentSession({
    read: async () => ({text: "disk", mtime: 7}),
    getText: () => text,
    applyText: (next: string) => { text = next; },
  });
  const errors: string[] = [];
  const keeper = createDraftKeeper({
    path: "/p/a.tex", getText: () => text, getBase: () => ({text: "disk", mtime: 7}),
    isDirty: () => session.state.dirty, window: h.win, fetchImpl: h.fetchImpl,
    onFailure: (message: string) => errors.push(message),
  });
  await session.load();
  const pending = keeper.restore((draft: unknown) => session.adoptDraft(draft));
  text = "local";
  session.markDirty();
  await pending;
  assert.equal(text, "local");
  assert.match(errors[0], /conflit/);
  assert.deepEqual(bodies(h.requests), []);
  await keeper.flush();
  assert.equal(bodies(h.requests)[0].revision, "", "aucun droit d'écraser le brouillon non fusionné");
});

test("après l'échec de l'effacement, enregistrer une seconde fois retente l'effacement avant de fermer", async () => {
  const h = harness();
  let dirty = true;
  let fail = true;
  const keeper = createDraftKeeper({
    path: "/p/a.tex", getText: () => "typed", getBase: () => ({text: "disk", mtime: 7}),
    isDirty: () => dirty, window: h.win,
    postToHost: h.postToHost,
    save: async () => {
      if (dirty) { dirty = false; keeper.setDirty(false); }
      return true;
    },
    fetchImpl: async (url: string, init?: Request["init"]) => {
      if (JSON.parse(init!.body!).clear && fail) return {ok: false, status: 500};
      return h.fetchImpl(url, init);
    },
  });
  keeper.setDirty(true);
  await keeper.flush();
  const ask = () => h.fire("message", {source: h.parent, data: {type: "atelier-save-document"}});
  ask();
  await h.settle();
  assert.equal(h.posted.at(-1).ok, false);
  assert.equal(h.posted.some((reply) => reply.dirty === false), false);
  fail = false;
  ask();
  await h.settle();
  assert.equal(h.posted.at(-2).dirty, false);
  assert.equal(h.posted.at(-1).ok, true);
});

test("un abandon en file ne doit pas effacer la frappe qui le suit", async () => {
  const h = harness();
  let text = "avant";
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const keeper = createDraftKeeper({
    path: "a.tex", window: h.win, getText: () => text, getBase: () => ({text: "base", mtime: 1}),
    isDirty: () => true,
    fetchImpl: async (url: string, init?: Request["init"]) => {
      await held;
      return h.fetchImpl(url, init);
    },
  });
  keeper.setDirty(true);
  const saving = keeper.flush();
  await h.settle();
  const discard = keeper.discard();
  text = "après";
  keeper.noteChange();
  release();
  assert.equal((await saving).ok, false);
  assert.equal((await discard).ok, false);
  assert.equal((await keeper.flush()).ok, true);
  assert.deepEqual(bodies(h.requests).map((body) => body.text), ["avant", "après"]);
});

test("la première frappe après l'accusé de brouillon prévient l'hôte même si le tampon reste modifié", async () => {
  const h = harness();
  const keeper = createDraftKeeper({
    path: "a.tex", window: h.win, getText: () => "avant", getBase: () => ({text: "base", mtime: 1}),
    isDirty: () => true, fetchImpl: h.fetchImpl, postToHost: h.postToHost,
  });
  keeper.setDirty(true);
  h.fire("message", {source: h.parent, data: {type: "atelier-flush-draft", requestId: "r"}});
  await h.settle();
  keeper.noteChange();
  keeper.noteChange();
  assert.deepEqual(h.posted.map((message) => message.type), ["atelier-dirty", "atelier-draft-flushed", "atelier-draft-invalidated"]);
  assert.equal(h.posted[1].ok, true);
  assert.equal(h.posted[2].path, "a.tex");
});

test("une réponse perdue autorise une nouvelle confirmation du même brouillon", async () => {
  const h = harness();
  let lost = true;
  const keeper = createDraftKeeper({
    path: "a.tex", window: h.win, getText: () => "reprise", getBase: () => ({text: "base", mtime: 1}),
    isDirty: () => true,
    fetchImpl: async (url: string, init?: Request["init"]) => {
      const reply = await h.fetchImpl(url, init);
      if (lost) { lost = false; throw new Error("réponse perdue"); }
      return reply;
    },
  });
  keeper.setDirty(true);
  assert.equal((await keeper.flush()).ok, false);
  assert.equal((await keeper.flush()).ok, true);
  const [first, second] = bodies(h.requests);
  assert.deepEqual(second, first);
  assert.equal((await keeper.discard()).ok, true);
  assert.equal(bodies(h.requests)[2].revision, "written");
});

test("annuler pendant une sauvegarde renouvelle la base du brouillon déjà confirmé", async () => {
  const h = harness();
  let text = "", land!: () => void;
  const disk = {text: "avant", mtime: 1, revision: "r1"};
  const keeper = createDraftKeeper({
    path: "a.tex", window: h.win, getText: () => text,
    getBase: () => ({text: session.state.baseline, mtime: session.state.mtime, revision: session.state.revision}),
    isDirty: () => session.state.dirty, fetchImpl: h.fetchImpl,
    pendingWrite: () => session.pendingWrite(),
    postToHost: h.postToHost,
  });
  const session = createDocumentSession({
    read: async () => disk,
    write: async (next: string) => {
      await new Promise<void>((resolve) => { land = resolve; });
      Object.assign(disk, {text: next, mtime: 2, revision: "r2"});
      return {mtime: disk.mtime, revision: disk.revision};
    },
    applyText: (next: string) => { text = next; }, getText: () => text,
    onDirtyChange: keeper.setDirty, onDraftBaseChange: keeper.baseChanged,
  });
  await session.load();
  text = "enregistré";
  session.markDirty();
  const save = session.save();
  text = "avant";
  keeper.noteChange();
  h.runTimers();
  await h.settle();
  const provisional = bodies(h.requests)[0];
  assert.deepEqual(provisional, {
    path: "a.tex", text: "avant", base: null, baseMtime: 1, baseRevision: "r1", revision: "",
  });
  land();
  assert.equal(await save, true);
  assert.equal(session.state.dirty, true);
  h.runTimers();
  await h.settle();
  assert.deepEqual(bodies(h.requests)[1], {
    path: "a.tex", text: "avant", base: "enregistré", baseMtime: 2, baseRevision: "r2", revision: "written",
  });
  assert.equal(h.posted.length, 1, "pas de faux passage au propre");
  const restored = createDocumentSession({
    read: async () => disk, write: async () => { throw new Error("écriture inattendue"); },
    merge: (base: string, local: string, remote: string) => local === base ? remote : null,
    applyText: (next: string) => { text = next; }, getText: () => text,
  });
  await restored.load();
  assert.equal(restored.adoptDraft(provisional), "conflict", "l’annulation survit même à un arrêt avant l’accusé");
  assert.equal(text, "avant");
  assert.equal(restored.state.revision, "r1");
  await restored.load();
  assert.equal(restored.adoptDraft(bodies(h.requests)[1]), "restored");
  assert.equal(text, "avant");
  assert.equal(restored.state.dirty, true);
});

test("la confirmation hôte attend aussi la sauvegarde suivante en file", async () => {
  const h = harness();
  let pending: Promise<void> | null = null, release!: () => void, base = "1";
  const keeper = createDraftKeeper({
    path: "a.py", window: h.win, getText: () => "reste", getBase: () => ({text: base, mtime: 1}),
    isDirty: () => true, fetchImpl: h.fetchImpl, pendingWrite: () => pending,
    postToHost: h.postToHost,
  });
  const start = () => { pending = new Promise<void>(go => { release = go; }); };
  keeper.setDirty(true);
  start();
  h.fire("message", {source: h.parent, data: {type: "atelier-flush-draft", requestId: "fermer"}});
  await h.settle();
  assert.equal(h.posted.length, 1);
  base = "2";
  keeper.baseChanged();
  release();
  start();
  await h.settle();
  assert.equal(h.posted.length, 1);
  base = "3";
  keeper.baseChanged();
  release();
  pending = null;
  await h.settle();
  assert.equal(h.posted.at(-1).ok, true);
  assert.equal(h.posted.at(-1).requestId, "fermer");
  h.runTimers();
  await h.settle();
  assert.deepEqual(bodies(h.requests).map(r => r.base), ["3"]);
  keeper.baseChanged();
  assert.equal(h.posted.at(-1).type, "atelier-draft-invalidated");
});

test("une sauvegarde tardive ne rétablit pas un brouillon volontairement abandonné", async () => {
  const h = harness();
  let pending: Promise<void> | null = new Promise(() => {});
  const keeper = createDraftKeeper({
    path: "a.tex", window: h.win, getText: () => "avant",
    getBase: () => ({text: "avant", mtime: 1, revision: "r1"}),
    isDirty: () => true, fetchImpl: h.fetchImpl, pendingWrite: () => pending,
  });
  keeper.setDirty(true);
  h.runTimers();
  await h.settle();
  assert.equal((await keeper.discard()).ok, true);
  pending = null;
  keeper.baseChanged();
  h.runTimers();
  await h.settle();
  h.fire("pagehide");
  assert.deepEqual(bodies(h.requests).map(body => body.clear ?? false), [false, true]);
});

// Suite de tests de la mécanique diff/versions/rewrap de l'éditeur.
// Verrouille les 9 corrections de la passe de solidification (2026-07-08) :
// toute régression future doit être attrapée ICI avant le build.
//
//   node gallery/tests/unit/diff_suite.mts   → « diff suite: ok (N tests) »
//
// Trois étages :
//   A. endpoints serveur réels (dépôt git temporaire, atelier-gallery-server
//      Rust spawné — voir gallery/tests/gallery_server.mts)
//   B. module diff_versions.js réel (harnais VM, stubs CodeMirror/DOM)
//   C. contrats des modules TypeScript extraits des surfaces éditeur
// Aucun appel réseau externe, aucun appel IA — < 30 s.

import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { spawnGalleryServer } from "../gallery_server.mts";
import { FakeVersions, sha256, type Seed } from "./versions_server.mts";
import type { VersionJournal } from "../../src/studio/core/version_journal.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GALLERY = path.resolve(HERE, "..", "..");
const ASSETS = path.join(GALLERY, "assets");

let passed = 0;
const TODOS = [];
const CONTRACT_FAILURES = [];
function todo(name, reason) { TODOS.push({name, reason}); }

function ok(name: string, cond: boolean, detail?: string) {
  if (cond) { passed++; return; }
  console.error(`✗ ${name}${detail ? " — " + detail : ""}`);
  process.exitCode = 1;
  throw new Error(`test failed: ${name}`);
}

function contractOk(name: string, cond: boolean, detail?: string) {
  if (cond) { passed++; return; }
  const message = `✗ ${name}${detail ? " — " + detail : ""}`;
  console.error(message);
  CONTRACT_FAILURES.push(message);
}

const INTERVENTION_SOURCES = new Set([
  "user-save", "external-reload", "external-merge", "external-conflict", "restore", "legacy",
]);
const INTERVENTION_STATUSES = new Set(["applied", "pending-conflict"]);

function git(args: readonly string[], cwd: string) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

// Le cœur de l'éditeur, tel que la page le charge : le journal des versions et
// la lecture des auteurs viennent d'ici, contre le vrai serveur (étage A) comme
// contre le serveur en mémoire (étage B).
const coreContext = vm.createContext({ console, TextEncoder });
vm.runInContext(fs.readFileSync(path.join(ASSETS, "studio_core.bundle.js"), "utf8"), coreContext);
const studioCore = coreContext.AtelierStudioCore;
const newJournal = (): VersionJournal => new studioCore.VersionJournal();

/** Serveur en mémoire déjà garni : texte de départ, pas, dernier texte connu. */
const journalOf = (base: string | null, entries: Seed["entries"], current: string | null, more: Seed = {}) =>
  new FakeVersions("/x/m.tex", { base, entries, current, ...more });
/** Un pas du journal. */
const step = (id: string, before: string, after: string, ts: number | null, source = "user-save", status = "applied") =>
  ({ id, before, after, ts, source, status });
/** Brouillon laissé dans le navigateur par une page fermée avant la réponse
 * du serveur. */
function draftOf(server: FakeVersions | null, write: (journal: VersionJournal) => void): string {
  const journal = newJournal();
  if (server) journal.absorb(server.state());
  write(journal);
  return journal.draft();
}
/** Une autre vue du même fichier écrit au journal, et son envoi passe. */
function otherView(server: FakeVersions, write: (journal: VersionJournal) => void): void {
  const journal = newJournal();
  journal.absorb(server.state());
  write(journal);
  server.post({ expectedRevision: journal.revision, ops: [...journal.batch().ops] });
}
const saveStep = (journal: VersionJournal, it: ReturnType<typeof step>): void => {
  journal.record(it);
  journal.setCurrent(it.after, it.ts);
};

// ---------------------------------------------------------------- A. serveur
async function serverTests() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "diffsuite-"));
  git(["init", "-q"], repo);
  git(["config", "user.email", "t@t"], repo);
  git(["config", "user.name", "t"], repo);
  fs.writeFileSync(path.join(repo, "m.tex"), "version un du texte\n");
  git(["add", "m.tex"], repo);
  git(["commit", "-qm", "redaction section intro"], repo);
  fs.writeFileSync(path.join(repo, "m.tex"), "version deux apres edit\n");
  git(["commit", "-aqm", "auto: reformule un passage"], repo);
  fs.writeFileSync(path.join(repo, "m.tex"), "version trois encore mieux\n");
  git(["commit", "-aqm", "auto: session 2026-07-08 13:31"], repo);
  const baseSha = git(["log", "--format=%h", "--grep=redaction"], repo).trim();

  const port = 19700 + 90 + Math.floor(Math.random() * 100);
  const srv = spawnGalleryServer({ root: repo, port });
  const j = async (url: string, opts?: RequestInit) => (await fetch(`http://localhost:${port}${url}`, opts)).json();
  try {
    let up = false;
    for (let i = 0; i < 40 && !up; i++) {
      await new Promise((r) => setTimeout(r, 250));
      try { up = (await j("/health")).ok; } catch {}
    }
    ok("serveur démarré", up);
    const file = path.join(repo, "m.tex");
    const q = "?path=" + encodeURIComponent(file);

    // /githead : la base saute les commits « auto: » (les deux formats)
    let r = await j("/githead" + q);
    ok("githead base significative", r.ok && r.text === "version un du texte\n" && r.sha === baseSha,
      JSON.stringify(r));
    const snapshotSha = git(["rev-parse", "HEAD~1"], repo).trim();
    r = await j(`/githead${q}&base=${snapshotSha}`);
    ok("githead snapshot explicite avant tour", r.ok && r.text === "version deux apres edit\n"
      && snapshotSha.startsWith(r.sha), JSON.stringify(r));

    // /gitlog + /gitshow
    r = await j("/gitlog" + q);
    ok("gitlog liste les commits", r.ok && r.items.length === 3 && r.items[2].msg.startsWith("redaction"));
    r = await j(`/gitshow${q}&sha=${baseSha}`);
    ok("gitshow contenu exact", r.ok && r.text === "version un du texte\n");
    r = await j(`/gitshow${q}&sha=;rm`);
    ok("gitshow refuse un sha invalide", r.ok === false);

    // /gitcommit : jalon --allow-empty quand l'arbre est propre mais ≠ base
    r = await j("/gitcommit", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: file, message: "ameliorer le texte v3" }) });
    ok("gitcommit jalon sur arbre propre", r.ok && r.sha, JSON.stringify(r));
    r = await j("/githead" + q);
    ok("base déplacée sur le jalon", r.ok && r.text === "version trois encore mieux\n");
    r = await j("/gitcommit", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: file, message: "doublon" }) });
    ok("gitcommit refuse sans changement", r.ok === false);

    // /versions : le journal de l'éditeur contre le vrai serveur. Ce que le
    // serveur fait seul (format, copies, reprises) : versions_journal.rs.
    const send = async (body: object) => {
      const response = await fetch(`http://localhost:${port}/versions`, { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    const reopen = async (at: string): Promise<VersionJournal> => {
      const journal = newJournal(), state = await j("/versions?path=" + encodeURIComponent(at));
      ok("versions : l'éditeur lit l'état du serveur", state.ok && journal.absorb(state), JSON.stringify(state).slice(0, 400));
      return journal;
    };
    // Même boucle que la page (`sendJournal`, diff_versions.ts).
    let heaviest = 0;
    const flush = async (at: string, journal: VersionJournal): Promise<string> => {
      const statuses: number[] = [];
      for (let batch = journal.batch(); batch && statuses.length < 9; batch = journal.batch()) {
        const { status, body } = await send({ path: at, expectedRevision: journal.revision, ops: batch.ops });
        statuses.push(status);
        heaviest = Math.max(heaviest, JSON.stringify(batch.ops).length);
        if (status === 200) journal.acknowledge(batch, body.revision);
        else if (status === 409) journal.absorb(body.state);
        else break;
      }
      return statuses.join();
    };
    const chain = (journal: VersionJournal) => Array.from(journal.steps, (it) => `${it.id}:${it.before}>${it.after}`).join("|");
    {
      const base = "avant\n", one = "apres\n", mine = "ma vue\n", theirs = "autre vue\n";
      const first = await reopen(file);
      first.anchorAt(base, { ts: 42 });
      saveStep(first, step("i-1", base, one, 43));
      ok("versions : le premier envoi est gardé", await flush(file, first) === "200" && first.revision === 1);
      const second = await reopen(file);
      ok("versions : relu à l'identique", chain(second) === `i-1:${base}>${one}` && second.anchor.text === base
        && second.anchor.ts === 42 && second.current.text === one && second.steps[0].ts === 43 && !second.waiting, chain(second));
      saveStep(second, step("i-3", one, theirs, 50, "external-reload"));
      ok("versions : l'autre vue écrit", await flush(file, second) === "200");
      saveStep(first, step("i-2", one, mine, 45));
      ok("versions : en retard d'une écriture, la vue reprend l'état puis passe", await flush(file, first) === "409,200");
      const both = await reopen(file);
      ok("versions : les pas des deux vues sont là, par date",
        chain(both) === `i-1:${base}>${one}|i-2:${one}>${mine}|i-3:${one}>${theirs}` && chain(first) === chain(both), chain(both));

      // Décisions de la revue (2026-09-11) : le localStorage du WebView meurt au
      // redémarrage (PIEGES_CONNUS §1), elles vivent donc dans le journal.
      const adjusted = "avant ajuste\n";
      both.decide("i-1", { base: adjusted, text: one });
      both.accept(both.steps[1]);
      ok("versions : décisions gardées", await flush(file, both) === "200");
      const review = await reopen(file);
      ok("versions : décisions relues avec leurs textes", review.decision("i-1").base === adjusted
        && review.decision("i-1").text === one && review.decision("i-1").accepted === false
        && review.decision("i-2").accepted === true && review.decision("i-3") === null);
      review.decide("i-1", null);
      ok("versions : décision retirée", await flush(file, review) === "200" && (await reopen(file)).decision("i-1") === null);
    }
    {
      // Le serveur en mémoire de l'étage B répond comme le vrai.
      const twin = path.join(repo, "jumeau.tex");
      fs.writeFileSync(twin, "un\n");
      const fake = new FakeVersions(twin);
      const [un, deux, trois] = ["un\n", "deux\n", "trois\n"];
      const append = (id: string, from: string, to: string, texts: object) => ({ type: "append", texts,
        intervention: { id, fromHash: sha256(from), toHash: sha256(to), ts: 5, source: "user-save", status: "applied" } });
      const requests: [string, number, object[]][] = [
        ["départ", 0, [{ type: "init", base: { hash: sha256(un), kind: "session", sha: "", ts: 1 }, texts: { [sha256(un)]: un } },
          append("t-1", un, deux, { [sha256(deux)]: deux })]],
        ["révision passée", 0, []],
        ["texte jamais reçu", 1, [append("t-2", deux, trois, {})]],
        ["texte sous une autre empreinte", 1, [append("t-2", deux, trois, { [sha256(trois)]: un })]],
        ["opération inconnue", 1, [{ type: "autre" }]],
        ["pas déjà gardé", 1, [append("t-1", un, deux, {})]],
        ["accepté", 2, [{ type: "review", id: "t-1", review: { baseHash: sha256(deux), textHash: sha256(deux), accepted: true }, texts: {} }]],
        ["décision retirée", 3, [{ type: "review", id: "t-1", review: null, texts: {} }]],
        ["décision d'un pas absent", 4, [{ type: "review", id: "x", review: { baseHash: sha256(un), textHash: sha256(un) }, texts: {} }]],
      ];
      for (const [label, expectedRevision, ops] of requests) {
        const real = await send({ path: twin, expectedRevision, ops }), told = fake.post({ expectedRevision, ops });
        const gist = ({ status, body }: { status: number; body: Record<string, any> }) =>
          JSON.stringify([status, body.ok, body.revision, body.error, body.hashes, Object.keys(body.state ?? {}).sort()]);
        ok(`serveur en mémoire fidèle : ${label}`, gist(real) === gist(told), `${gist(real)} ≠ ${gist(told)}`);
      }
      const seen = newJournal();
      seen.absorb(fake.state());
      const real = await reopen(twin);
      ok("serveur en mémoire fidèle : même journal à la fin", chain(real) === chain(seen) && real.revision === seen.revision, chain(real));
    }
    {
      // Un chapitre de 80 Ko enregistré 130 fois par deux vues du même fichier.
      // Avant le 2026-12-23, le serveur refusait tout à partir de la 96e fois.
      const chapter = path.join(repo, "chapitre.tex");
      const paragraphs = Array.from({ length: 160 }, (_, i) =>
        `Paragraphe ${i} sur l'albédo des glaciers. ${"La neige fraîche réfléchit la lumière, la suie l'assombrit. ".repeat(8)}`);
      const textNow = () => paragraphs.join("\n\n") + "\n";
      fs.writeFileSync(chapter, textNow());
      const views = [await reopen(chapter), await reopen(chapter)];
      const written: string[] = [textNow()];
      views[0].anchorAt(written[0], { ts: 1 });
      const answers = new Set<string>();
      for (let i = 1; i <= 130; i++) {
        paragraphs[(i * 37) % 160] += ` Retouche ${i}.`;
        written.push(textNow());
        const view = views[i % 3 ? 0 : 1];
        saveStep(view, step(`save-${String(i).padStart(3, "0")}`, written[i - 1], written[i], i + 1));
        answers.add(await flush(chapter, view));
      }
      const back = await reopen(chapter);
      ok("130 enregistrements d'un chapitre : aucun refusé", [...answers].sort().join(" ") === "200 409,200", [...answers].join(" "));
      ok("130 enregistrements d'un chapitre : tous là, au caractère près", back.steps.length === 130
        && Array.from(back.steps).every((it, i) => it.before === written[i] && it.after === written[i + 1])
        && back.anchor.text === written[0] && back.current.text === written[130], String(back.steps.length));
      ok("un enregistrement n'envoie que son texte", heaviest < 2.2 * written[130].length, String(heaviest));
    }
    {
      // Journal écrit par la version d'avant de l'app : il revient, et reste
      // lisible par elle.
      const old = path.join(repo, "ancien.tex");
      fs.writeFileSync(old, "trois\n");
      const store = path.join(repo, ".fig_thumbs", "dv_versions",
        crypto.createHash("md5").update(fs.realpathSync(old)).digest("hex") + ".json");
      const raw = JSON.stringify({ items: [{ b: "un\n", t: 1 }, { b: "deux\n", t: 2 }], last: "trois\n" });
      fs.writeFileSync(store, raw);
      const journal = await reopen(old);
      ok("journal d'avant repris", Array.from(journal.steps, (it) => it.before + it.after).join("") === "un\ndeux\ndeux\ntrois\n"
        && journal.anchor.text === "un\n" && journal.current.text === "trois\n" && journal.snapshots.length === 3, chain(journal));
      saveStep(journal, step("neuf", "trois\n", "quatre\n", 3));
      ok("journal d'avant : la suite s'y ajoute, l'ancien fichier reste intact", await flush(old, journal) === "200"
        && (await reopen(old)).steps.length === 3 && fs.readFileSync(store, "utf8") === raw);
    }

    // /commitmsg : pas de diff vs base → ok:false (pas d'appel IA)
    r = await j("/commitmsg" + q);
    ok("commitmsg sans diff → refus propre", r.ok === false);

    // sécurité : chemin hors projet refusé
    r = await j("/githead?path=" + encodeURIComponent("/etc/hosts"));
    ok("githead hors projet refusé", r.ok === false);
  } finally {
    srv.kill("SIGKILL");
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

// ------------------------------------------------- B. module diff_versions.js
function makeModuleHarness({
  headText = null,
  // Journal gardé par le serveur ; `restoreGate` retient la réponse du GET.
  server = null as FakeVersions | null,
  restoreGate = null,
  // À chaque envoi : une autre vue du même fichier peut écrire, et la réponse
  // rendue ici remplace celle du serveur (`"coupure"` : aucune réponse).
  onPost = null,
  // Ce que garde le navigateur ; `draft` : brouillon laissé par une page fermée.
  storage = new Map<string, string>(),
  draft = null,
  // Texte du fichier sur le disque, s'il diffère de l'éditeur.
  getSaved = null,
  isDirty = null,
  headTs = 0,
  filePath = "/x/m.tex",
  restoreResult = true,
  gitItems = [],
  gitTexts = {},
  workerAvailable = false,
  search = "",
  onMarks = null,
  onNavigate = null,
  individualReview = false,
  textWithoutAgent = null,
  // Délai au-delà duquel setTimeout est RETENU (h.runTimers) au lieu d'être
  // synchrone. 399 retient l'envoi d'avant la réponse du serveur (400 ms) : il
  // part alors après elle, comme dans le navigateur.
  syncTimeoutMax = 400,
}: Record<string, any> = {}) {
  const el = () => {
    const e: Record<string, any> = { style: {} as Record<string, any>, classList: { add(..._args) {}, remove(..._args) {}, toggle(..._args) {}, contains: () => false }, _children: [],
      appendChild(n) { e._children.push(n); return n; }, insertBefore(n) { e._children.push(n); return n; },
      append(...nodes) { nodes.forEach((n) => e.appendChild(n)); },
      querySelectorAll: () => [], addEventListener(..._args) {}, dataset: {} as Record<string, any>, disabled: false,
      setAttribute(name: string|number, value) { (e._attrs ??= {})[name] = String(value); },
      getBoundingClientRect: () => ({}), onclick: null, contains: () => false };
    // mémoïsé : le module garde des refs internes (navPrev…) — les tests doivent
    // retrouver LES MÊMES stubs via le même sélecteur
    e.querySelector = (s: string|number) => ((e._q ??= {})[s] ??= el());
    Object.defineProperty(e, "textContent", { get() { return e._t || ""; }, set(v) { e._t = v; } });
    Object.defineProperty(e, "innerHTML", { get() { return e._h || ""; }, set(v) { e._h = v; } });
    return e;
  };
  const marksLog = [];
  const gutterLog = [];
  const scrollLog = [];
  const posts = [];
  const workers: any[] = [];
  const headRequests: string[] = [];
  const docListeners = [];
  const timers = new Map();
  let timerSeq = 0;
  const runTimers = (maxDelay = Infinity) => {
    let fired = 0;
    for (const [id, { f, d }] of [...timers]) {
      if (d > maxDelay) continue;
      timers.delete(id); f(); fired++;
    }
    return fired;
  };
  const body = el();
  const versions: FakeVersions = server ?? new FakeVersions(filePath);
  if (draft !== null) storage.set("texDiffV1:" + filePath + "#fermee", draft);
  const activeHead = { text: headText, ts: headTs, sha: "abc1234" };
  const cm: Record<string, any> = {
    _v: "",
    getValue() { return cm._v; },
    lineCount() { return cm._v.split("\n").length; },
    posFromIndex(i: number) {
      const upto = cm._v.slice(0, i);
      return { line: (upto.match(/\n/g) || []).length, ch: i - (upto.lastIndexOf("\n") + 1), _idx: i };
    },
    indexFromPos(p) { return p._idx ?? 0; },
    getCursor() { return cm.posFromIndex(0); },
    getViewportAnchor() { return {line: 77, ch: 0}; },
    setValue(v: string) { cm._v = v; },
    getOption() { return false; },
    setBookmark(pos, o) { marksLog.push({ type: "del", idx: pos._idx, text: o.widget._t }); return { clear() { marksLog.push({type:"clear"}); } }; },
    markText(f, t) { marksLog.push({ type: "add", from: f._idx, to: t._idx }); return { clear() { marksLog.push({type:"clear"}); } }; },
    _options: {} as Record<string, any>,
    setOption(name: string|number, value) { cm._options[name] = value; }, operation(f: () => void) { f(); },
    _heard: [] as { type: string; heard: (cm: unknown, change: { origin: string }) => void }[],
    on(type: string, heard: (cm: unknown, change: { origin: string }) => void) { cm._heard.push({ type, heard }); },
    clearGutter() { gutterLog.length = 0; },
    setGutterMarker(line, g, cell) { gutterLog.push({ line, html: cell._h }); },
    scrollIntoView(pos) { scrollLog.push(pos); }, refresh(..._args) {}, setCursor(..._args) {}, addLineClass(..._args) {}, removeLineClass(..._args) {},
  };
  const ctx: import("node:vm").Context = {
    window: {} as Record<string, any>, console, Date, JSON, Math, Infinity, crypto: crypto.webcrypto, TextEncoder,
    URLSearchParams, location: { search },
    document: { getElementById: () => null, createElement: el, head: { appendChild(..._args) {} },
      body, addEventListener(type, fn, opts) { docListeners.push({ type, fn, opts }); },
      querySelector: () => null },
    localStorage: {
      get length() { return storage.size; },
      key: (at: number) => [...storage.keys()][at] ?? null,
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    fetch: (u, opts: { method: string; body: string; }) => {
      const url = String(u);
      if (url.startsWith("/githead")) {
        headRequests.push(url);
        return activeHead.text === null
          ? Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
          : Promise.resolve({ json: () => Promise.resolve({ ok: true, text: activeHead.text, sha: activeHead.sha, ts: activeHead.ts }) });
      }
      if (url.startsWith("/versions") && opts && opts.method === "POST") {
        const payload = JSON.parse(opts.body);
        posts.push(payload);
        const answer = onPost?.({ count: posts.length, payload, server: versions }) ?? versions.post(payload);
        if (answer === "coupure") return Promise.reject(new TypeError("Failed to fetch"));
        return Promise.resolve({ status: answer.status, json: () => Promise.resolve(answer.body) });
      }
      if (url.startsWith("/versions")) {
        const reply = { json: () => Promise.resolve(state) }, state = { ok: true, ...versions.state() };
        return Promise.resolve(restoreGate).then(() => reply);
      }
      if (url.startsWith("/gitlog"))
        return Promise.resolve({ json: () => Promise.resolve({ok: true, items: gitItems}) });
      if (url.startsWith("/gitshow")) {
        const sha = new URL(url, "http://x").searchParams.get("sha");
        return Promise.resolve({ json: () => Promise.resolve(
          Object.prototype.hasOwnProperty.call(gitTexts, sha)
            ? { ok: true, text: gitTexts[sha] } : { ok: false }) });
      }
      return new Promise((..._args) => {});
    },
    setInterval(f) { ctx.__tick = f; return 1; }, clearInterval(..._args) {},
    // ≤ 400 ms : synchrone (envoi du journal). Au-delà (toast Annuler 8 s,
    // flash, nouvel essai…) : retenu dans `timers`, déclenché par
    // h.runTimers(maxDelay).
    setTimeout(f: () => void, d: number) {
      if (f && (d === undefined || d <= syncTimeoutMax)) { f(); return 0; }
      const id = ++timerSeq; timers.set(id, { f, d }); return id;
    },
    clearTimeout(id) { timers.delete(id); },
  };
  if (workerAvailable) ctx.Worker = class {
  declare posts: undefined[];
  declare onmessage: (event:{data:any})=>void;
  declare onerror: (error:Error)=>void;
  declare terminated: true;

    declare url: string;
    constructor(url) { this.url = url; this.posts = []; this.onmessage = null; this.onerror = null; workers.push(this); }
    postMessage(message) { this.posts.push(message); }
    terminate() { this.terminated = true; }
    respond(message) { this.onmessage?.({data: message}); }
    fail() { this.onerror?.(new Error("worker failed")); }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ASSETS, "diff.min.js"), "utf8"), ctx);
  ctx.Diff = ctx.window.Diff || ctx.Diff;
  vm.runInContext(fs.readFileSync(path.join(ASSETS, "diff_versions.js"), "utf8"), ctx);
  const notes = [];
  const tag = el();
  const restore = el();
  const restored = [];
  // groupe qui capture le navPill inséré par ensureNavUi (timeline ‹ k/N ›)
  const group = el();
  let navPill = null;
  group.insertBefore = (n) => { group._children.push(n); if (n && n.id === "dvNav") navPill = n; };
  const dv = ctx.window.DiffVersions({
    getCm: () => cm, path: filePath, notify: (m) => notes.push(m),
    els: { tag, prev: null, next: null, restore, group },
    restoreText: async (text) => { restored.push(text); return restoreResult; },
    createJournal: newJournal,
    ...(getSaved ? { getSaved } : {}),
    ...(isDirty ? { isDirty } : {}),
    ...(onMarks ? { onMarks } : {}),
    ...(onNavigate ? { onNavigate } : {}),
    ...(individualReview ? { individualReview: true } : {}),
    ...(textWithoutAgent ? { textWithoutAgent } : {}),
  });
  // ⌘Z dans l'éditeur : le texte d'avant revient et l'éditeur le dit.
  const undoTyping = async (text: string) => {
    cm._v = text;
    for (const { type, heard } of cm._heard) if (type === "change") heard(cm, { origin: "undo" });
    await sleep(50);
  };
  const fireKeydown = (e) => docListeners
    .filter((l) => l.type === "keydown")
    .forEach((l) => l.fn({ preventDefault(..._args) {}, stopPropagation(..._args) {}, ...e }));
  const nav = () => navPill && {
    prev: navPill._children.find((child: { dataset: { d: string; }; }) => child?.dataset?.d === "-1") || navPill.querySelector('[data-d="-1"]'),
    next: navPill._children.find((child: { dataset: { d: string; }; }) => child?.dataset?.d === "1") || navPill.querySelector('[data-d="1"]'),
    count: tag.querySelector(".dv-count"),
  };
  const historyButton = () => group._children.find((child) => child && child.id === "dvHist") || null;
  const historyRows = () => {
    const pop = body._children.find((child) => child?._q?.["#dvHistList"]);
    return pop?._q?.["#dvHistList"]?._children || [];
  };
  const setHead = (text, ts, sha = activeHead.sha) => Object.assign(activeHead, { text, ts, sha });
  return { ctx, cm, dv, tag, group, restore, restored, notes, marksLog, gutterLog, scrollLog, posts, server: versions, workers, headRequests, nav, storage, setHead, filePath,
    historyButton, historyRows, fireKeydown, undoTyping, runTimers, timers };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Ce qu'une page rouverte maintenant retrouverait : le brouillon laissé dans
 * le navigateur, puis le journal du serveur. */
function reopened(h): VersionJournal {
  const journal = newJournal();
  for (const [key, draft] of h.storage) if (key.startsWith("texDiffV1:" + h.filePath + "#")) journal.absorbDraft(draft);
  journal.absorb(h.server.state());
  return journal;
}
function persistedState(h) {
  const { steps, snapshots, current } = reopened(h);
  return {
    interventions: Array.from(steps, ({ id, before, after, ts, source, status }) => ({ id, before, after, ts, source, status })),
    legacySnapshots: Array.from(snapshots, ({ text, ts, label }) => ({ text, ts, label })),
    last: current?.text ?? null,
  };
}
const persistedInterventions = (h) => persistedState(h).interventions;
/** Décisions de la revue qu'une page rouverte retrouverait, par intervention. */
function persistedReview(h): Record<string, { base: string; text: string; accepted?: true }> {
  const journal = reopened(h);
  return Object.fromEntries(Array.from(journal.steps).flatMap(({ id }) => {
    const choice = journal.decision(id);
    return choice ? [[id, { base: choice.base, text: choice.text, ...(choice.accepted ? { accepted: true as const } : {}) }]] : [];
  }));
}

function assertPersistedInterventions(name: string, h, expected, expectedLegacy = []) {
  const payload = persistedState(h);
  const actual = payload.interventions;
  const shapeOk = Array.isArray(actual) && actual.every((it) => it
    && typeof it.before === "string"
    && typeof it.after === "string"
    && INTERVENTION_SOURCES.has(it.source)
    && INTERVENTION_STATUSES.has(it.status));
  const valuesOk = shapeOk && actual.length === expected.length && expected.every((want, i: string|number) => {
    const got = actual[i];
    return got.before === want.before && got.after === want.after
      && got.source === want.source && got.status === want.status;
  });
  const legacy = payload && payload.legacySnapshots;
  const legacyOk = Array.isArray(legacy) && legacy.length === expectedLegacy.length
    && expectedLegacy.every((want, i) => legacy[i] && legacy[i].text === want.text
      && legacy[i].ts === want.ts && typeof legacy[i].label === "string");
  contractOk(`${name}: une page rouverte retrouve {before, after, source, status}`,
    valuesOk && legacyOk, JSON.stringify(payload));
}

async function moduleTests() {
  {
    const baseSha = "a".repeat(40);
    const h = makeModuleHarness({
      headText: "avant agent\n",
      search: `?diff=1&base=${baseSha}`,
    });
    h.cm._v = "après agent\n";
    h.ctx.__tick();
    await sleep(0);
    contractOk("ouverture IDE diff transmet le snapshot exact",
      h.headRequests.some((url) => url.includes(`base=${baseSha}`)), JSON.stringify(h.headRequests));
    contractOk("ouverture IDE diff active la comparaison lecture seule",
      h.dv.isShown() && h.cm._options.readOnly === true,
      JSON.stringify({shown:h.dv.isShown(), options:h.cm._options, notes:h.notes}));
  }

  // B0. Contrat Worker: same-origin, stale ignoré, cache et annulation de vue.
  contractOk("diff worker source incluse", fs.existsSync(path.join(ASSETS, "diff_worker.js")));
  {
    const base = "alpha base\n", first = "alpha premier\n", second = "alpha deuxieme\n";
    const h = makeModuleHarness({headText: base, workerAvailable: true});
    h.cm._v = first; h.dv.push(base, first); h.tag.onclick();
    const worker = h.workers[0];
    const request1 = worker?.posts.at(-1);
    h.cm._v = second; h.dv.push(first, second);
    const worker2 = h.workers.at(-1), request2 = worker2?.posts.at(-1);
    contractOk("nouvelle generation termine physiquement ancien worker",
      worker?.terminated === true && worker2 !== worker && request1?.requestId < request2?.requestId,
      JSON.stringify({workers:h.workers.length, request1, request2}));
    worker2?.respond({requestId: request2?.requestId, parts: [{removed:true,value:base},{added:true,value:second}]});
    await sleep(0);
    const afterLatest = h.notes.at(-1);
    const marksAfterLatest = h.marksLog.length;
    worker?.respond({requestId: request1?.requestId, parts: [{removed:true,value:base},{added:true,value:first}]});
    await sleep(0);
    contractOk("worker resultat stale ignore", h.notes.at(-1) === afterLatest && h.marksLog.length === marksAfterLatest,
      JSON.stringify({notes:h.notes, marks:h.marksLog}));

    h.cm._v = "alpha troisieme\n"; h.dv.push(second, h.cm._v);
    const worker3 = h.workers.filter(item => item.posts.some((post) => post.kind !== "gutter")).at(-1);
    contractOk("nouveau calcul efface anciennes marques immediatement",
      h.marksLog.slice(marksAfterLatest).some(mark => mark.type === "clear"), JSON.stringify(h.marksLog));
    worker3.fail(); await sleep(0);
    contractOk("worker error declenche fallback visible",
      h.notes.at(-1) === "diff Worker indisponible — fallback local", JSON.stringify(h.notes.slice(-3)));

    const postCount = worker2.posts.length;
    h.dv.compareExternal(base, "cache-pair");
    const cacheWorker = h.workers.at(-1), cachedRequest = cacheWorker.posts.at(-1);
    if(cacheWorker.posts.length > postCount) cacheWorker.respond({requestId:cachedRequest.requestId,
      parts:[{removed:true,value:base},{added:true,value:second}]});
    await sleep(0);
    h.dv.compareExternal(base, "cache-pair");
    const renderWorkers = h.workers.filter(item => item.posts.some((post) => post.kind !== "gutter"));
    contractOk("worker cache paire identique evite recalcul", renderWorkers.length <= 3,
      JSON.stringify(h.workers.map(item => item.posts)));
    h.tag.onclick();
    const beforeCancel = h.marksLog.length;
    const pendingWorker = h.workers.at(-1), pending = pendingWorker.posts.at(-1);
    pendingWorker.respond({requestId:pending.requestId, parts:[{removed:true,value:base},{added:true,value:"stale ferme\n"}]});
    await sleep(0);
    contractOk("worker fermeture annule rendu pending", !h.dv.isShown() && h.marksLog.length === beforeCancel,
      JSON.stringify(h.marksLog));
  }
  {
    const before = "avant\n", after = "après\n";
    const h = makeModuleHarness({headText: before});
    h.cm._v = after;
    h.dv.push(before, after);
    h.tag.onclick();
    h.tag.onclick();
    const restored = h.scrollLog.at(-1);
    contractOk("sortie du diff restaure la ligne logique visible",
      !h.dv.isShown() && restored?.line === 77,
      JSON.stringify({shown:h.dv.isShown(), scroll:h.scrollLog}));
  }
  {
    const base = "ligne ancienne longue\n".repeat(1800);
    const after = "ligne nouvelle longue\n".repeat(1800);
    const h = makeModuleHarness({headText: base, workerAvailable: false});
    h.cm._v = after; h.dv.push(base, after); h.tag.onclick();
    await sleep(20);
    contractOk("fallback >50000 avertit rendu lignes exact",
      h.notes.some((note) => note === "diff détaillé indisponible — affichage par lignes"), JSON.stringify(h.notes.slice(-3)));
  }
  {
    const head="a\nb\nc\n",after="a\nB\nc\n",h=makeModuleHarness({headText:head,workerAvailable:true});
    h.cm._v=after; h.ctx.__tick(); await sleep(0);
    const gutterWorker=h.workers.find(item=>item.posts.some((post)=>post.kind==="gutter"));
    const request=gutterWorker?.posts.find((post)=>post.kind==="gutter");
    gutterWorker?.respond({requestId:request?.requestId,gutter:{blocks:1,markers:[{line:1,openLine:1,kind:"modified",deleted:false}]}});
    await sleep(0);
    contractOk("gouttiere applique resultat Worker async",request?.before===head&&request?.after===after
      &&h.gutterLog.length===1&&h.gutterLog[0].line===1,JSON.stringify({request,gutter:h.gutterLog}));
  }
  // B1. fusion sémantique : phrase récrite par un agent → peu de stops, offsets sûrs
  {
    const h = makeModuleHarness();
    const before = "By contrast, the no-fire carbon coefficient carries the opposite, physically implausible sign; we do not read this sign contrast as evidence of specificity, and instead argue specificity from the independent May fire/no-fire contrast.\n";
    const after = "By contrast, the no-fire carbon coefficient has the opposite, physically unexpected sign. We do not treat this sign flip as proof that fire itself is responsible; that case is made instead by the independent May fire/no-fire comparison.\n";
    h.cm._v = after;
    h.dv.push(before, after);
    h.tag.onclick();
    const note = h.notes[h.notes.length - 1];
    ok("fusion sémantique ≤ 4 stops", /· [1-4] modifications?/.test(note), note);
    for (const m of h.marksLog)
      if (m.type === "add") ok("offsets add valides", after.slice(m.from, m.to).trim().length > 0);
  }

  // B2. bruit de rewrap (mot descendu ET remonté) → aucun changement
  {
    const h = makeModuleHarness();
    const before = "Because this\nstricter model absorbs real signal, we report the effect in the\ntransition zone here.\n";
    const after = "Because this stricter\nmodel absorbs real signal, we report the effect in the transition\nzone here.\n";
    h.cm._v = after;
    h.dv.push(before, after);
    ok("rewrap-only : aucune version créée", h.notes.length === 0 || !h.notes.some((n) => /comparaison/.test(n)));
    // forcé via une vraie modif + retours déplacés : le bruit reste filtré
    const before2 = before.replace("here", "ICI");
    h.cm._v = after; // after garde "here" → 1 vraie modif + rewrap
    h.dv.push(before2, after);
    h.tag.onclick();
    const note = h.notes[h.notes.length - 1];
    ok("rewrap + 1 modif : 1 seule modification", /· 1 modification /.test(note), note);
  }

  // B3. sauvegarde blancs-seulement : pas de version vide, idx stable
  {
    const h = makeModuleHarness();
    h.cm._v = "aa bb\ncc\n";
    h.dv.push("aa\nbb cc\n", "aa bb\ncc\n");
    h.tag.onclick(); // ne doit PAS s'ouvrir (aucune version)
    ok("version blancs-seulement refusée", !h.notes.some((n) => /comparaison/.test(n)));
  }

  // B4. gouttière : rewrap + 1 mot changé → 1 barre ; rewrap pur → 0
  {
    const head = "Le glacier recule chaque annee sous\nl'effet de la temperature et du feu\nqui depose du carbone sombre sur la\nsurface de la glace en ete.\n";
    const h = makeModuleHarness({ headText: head });
    h.cm._v = "Le glacier recule chaque annee sous l'effet\nde la temperature et du INCENDIE qui depose\ndu carbone sombre sur la surface de la\nglace en ete.\n";
    h.ctx.__tick();
    await sleep(30);
    ok("gouttière raffinée : 1 barre", h.gutterLog.length === 1 && h.gutterLog[0].html.includes("bar m"),
      JSON.stringify(h.gutterLog));
    h.cm._v = "Le glacier recule chaque annee sous l'effet\nde la temperature et du feu qui depose\ndu carbone sombre sur la surface de la\nglace en ete.\n";
    h.gutterLog.length = 0;
    const h2 = makeModuleHarness({ headText: head });
    h2.cm._v = h.cm._v;
    h2.ctx.__tick();
    await sleep(30);
    ok("gouttière rewrap pur : 0 barre", h2.gutterLog.length === 0, JSON.stringify(h2.gutterLog));
  }

  // B5. gouttière : ajout net → vert ; suppression nette → triangle
  {
    const h = makeModuleHarness({ headText: "a\nb\nc\n" });
    h.cm._v = "a\nb\nnouvelle ligne pleine de mots\nc\n";
    h.ctx.__tick();
    await sleep(30);
    ok("ajout net → barre verte", h.gutterLog.length === 1 && h.gutterLog[0].html.includes("bar a"));
    const h2 = makeModuleHarness({ headText: "a\nb pleine de mots\nc\n" });
    h2.cm._v = "a\nc\n";
    h2.ctx.__tick();
    await sleep(30);
    ok("suppression nette → triangle", h2.gutterLog.length === 1 && h2.gutterLog[0].html.includes("dv-del"));
  }

  // B6. Un enregistrement part aussitôt, en opérations ; une fois le serveur
  // d'accord, il ne reste rien dans le navigateur.
  {
    const h = makeModuleHarness({ headText: "base\n" });
    h.cm._v = "base MODIFIEE\n";
    h.dv.push("base\n", "base MODIFIEE\n");
    await sleep(30);
    const p = h.posts[h.posts.length - 1];
    const stored = persistedState(h);
    ok("persist POST compact ops+revision seulement", h.posts.length === 1
      && Object.keys(p).sort().join(",") === "expectedRevision,ops,path"
      && p.ops.some((op: { type: string; }) => op.type === "append")
      && stored.interventions.length === 1
      && stored.interventions[0].before === "base\n"
      && stored.interventions[0].after === "base MODIFIEE\n"
      && stored.last === "base MODIFIEE\n", JSON.stringify(p));
    ok("persist acquitté : plus de brouillon dans le navigateur", h.storage.size === 0, JSON.stringify([...h.storage.keys()]));
  }
  {
    const h = makeModuleHarness({ headText: "v base\n",
      server: journalOf("ancienne version\n", [step("s-1", "ancienne version\n", "v base\n", 1)], "v base\n") });
    h.cm._v = "v base\n";
    h.ctx.__tick();
    await sleep(30);
    h.tag.onclick();
    ok("restore serveur : comparaison dispo", h.notes.some((n) => /comparaison/.test(n)), h.notes.join("|"));
  }

  // B7. rattrapage : fichier changé pendant que l'app était fermée → version
  {
    const known = "t base AVANT fermeture\n", now = "t base APRES agent\n";
    const h = makeModuleHarness({ headText: "t base\n", server: journalOf(known, [], known) });
    h.cm._v = now;
    h.ctx.__tick();
    await sleep(30);
    ok("rattrapage hors-session", h.notes.some((n) => /app était fermée/.test(n)), h.notes.join("|"));
    const saved = persistedState(h);
    ok("rattrapage hors-session : une écriture de l'agent, une seule fois", saved.interventions.length === 1
      && saved.interventions[0].before === known && saved.interventions[0].after === now
      && saved.interventions[0].source === "external-reload" && saved.last === now, JSON.stringify(saved));
  }
  // B7b. Un brouillon non enregistré remis dans l'éditeur n'est pas une
  // écriture de l'agent : le rattrapage lit le fichier, pas l'éditeur
  // (2026-12-23). Tant que le fichier n'est pas lu, il attend.
  {
    const disk = "texte du fichier\n";
    let saved: string | null = null;
    let checks = 0;
    const h = makeModuleHarness({ headText: disk, server: journalOf(disk, [], disk), getSaved: () => saved,
      isDirty: () => { checks++; return true; } });
    h.cm._v = "texte du fichier et ce que je tapais\n";
    h.ctx.__tick();
    await sleep(30);
    ok("fichier pas encore lu : l'historique attend", h.headRequests.length === 0, JSON.stringify(h.headRequests));
    saved = disk;
    h.ctx.__tick();
    await sleep(30);
    ok("brouillon remis à l'ouverture : aucune intervention inventée",
      h.headRequests.length === 1 && h.posts.length === 0 && persistedInterventions(h).length === 0,
      JSON.stringify({ posts: h.posts, notes: h.notes }));
    ok("sans rattrapage, aucun contrôle du tampon", checks === 0);
  }
  // B7c. Le brouillon rétabli est en conflit avec le fichier lu au démarrage.
  // Le journal conserve le changement sans remplacer l'alerte de l'éditeur.
  {
    const before = "version initiale\n", disk = "version du fichier\n";
    const h = makeModuleHarness({headText: before, server: journalOf(before, [], before),
      getSaved: () => disk, isDirty: () => true});
    h.cm._v = "mon brouillon\n";
    h.ctx.__tick();
    await sleep(30);
    ok("rattrapage avec brouillon : l’alerte de l’éditeur reste visible",
      !h.notes.some((n) => /app était fermée/.test(n)) && persistedState(h).last === disk, JSON.stringify(h.notes));
  }

  // B8. cible par défaut du ± = base (cumulatif), et stable pendant l'affichage
  // (les deux modifs sont éloignées de > 16 car. pour ne pas être fusionnées)
  {
    const base = "mot un pour commencer la phrase et ensuite beaucoup de texte commun avant trois\n";
    const s1 = "mot UN pour commencer la phrase et ensuite beaucoup de texte commun avant trois\n";
    const s2 = "mot UN pour commencer la phrase et ensuite beaucoup de texte commun avant TROIS\n";
    const h = makeModuleHarness({ headText: base });
    h.cm._v = s1;
    h.ctx.__tick();
    await sleep(30);
    h.dv.push(base, s1); // save 1
    h.cm._v = s2;
    h.dv.push(s1, s2);   // save 2
    await sleep(30);
    h.tag.onclick();
    const note = h.notes[h.notes.length - 1];
    ok("± par défaut = base, cumulatif", /HEAD \(abc1234\) · 2 modifications/.test(note), note);
  }

  // B9. contrat du journal explicite : une action reste une intervention, même
  // lorsqu'elle touche plusieurs paragraphes éloignés.
  {
    const base = [
      "Premier paragraphe sur la neige fraiche et la glace claire du bassin alpin.",
      "Cette deuxieme ligne intacte documente les observations du debut de saison.",
      "Une troisieme ligne intacte termine ce premier paragraphe substantiel.",
      "",
      "Deuxieme paragraphe entierement intact entre les zones modifiees.",
      "Il contient plusieurs observations longues qui ne changent pas pendant l'action.",
      "Sa derniere ligne fournit une separation textuelle volontairement importante.",
      "",
      "Troisieme paragraphe sur la temperature moyenne du site de mesure.",
      "Cette ligne centrale reste intacte pour espacer les deux modifications.",
      "Le paragraphe se termine avec une autre phrase scientifique conservee.",
      "",
      "Quatrieme paragraphe intact servant de second grand espace documentaire.",
      "Ses donnees et son interpretation restent strictement identiques.",
      "Une ligne finale intacte precede la derniere zone de changement.",
      "",
      "Cinquieme paragraphe sur l'albedo de surface mesure en fin de saison.",
      "Cette conclusion conserve encore une ligne complete sans modification.",
      "",
    ].join("\n");
    const after = base
      .replace("neige fraiche", "neige soufflee")
      .replace("temperature moyenne", "temperature estivale")
      .replace("albedo de surface", "albedo estival");
    const h = makeModuleHarness({ headText: base });
    h.cm._v = after;
    h.dv.push(base, after, { source: "user-save", status: "applied" });
    await sleep(0);
    assertPersistedInterventions("journal user-save multi-paragraphes", h, [
      { before: base, after, source: "user-save", status: "applied" },
    ]);
    h.tag.onclick();
    const nav = h.nav();
    contractOk("une action multi-paragraphes = tout · 1", nav?.count.textContent === "tout · 1", nav?.count.textContent);
    nav?.prev.onclick();
    contractOk("une action multi-paragraphes = 1 / 1", nav?.count.textContent === "1 / 1", nav?.count.textContent);
  }

  // B10. sources externes explicites : reload appliqué, merge dans un buffer
  // dirty, et conflit conservé sans prétendre que le disque est appliqué.
  {
    const base = "alpha utilisateur\nligne commune longue\nomega agent\n";
    const disk = base.replace("omega agent", "omega agent externe");
    const h = makeModuleHarness({ headText: base });
    h.cm._v = disk;
    h.dv.push(base, disk, { source: "external-reload", status: "applied" });
    await sleep(0);
    assertPersistedInterventions("journal external-reload", h, [
      { before: base, after: disk, source: "external-reload", status: "applied" },
    ]);
  }
  {
    const base = "alpha utilisateur\nligne commune longue\nomega agent\n";
    const mine = base.replace("alpha utilisateur", "alpha local non sauvegarde");
    const disk = base.replace("omega agent", "omega agent externe");
    const merged = mine.replace("omega agent", "omega agent externe");
    const h = makeModuleHarness({ headText: base });
    h.cm._v = merged;
    h.dv.push(base, disk, { source: "external-merge", status: "applied" });
    await sleep(0);
    assertPersistedInterventions("journal external-merge dirty", h, [
      { before: base, after: disk, source: "external-merge", status: "applied" },
    ]);
    h.tag.onclick();
    const nav = h.nav();
    nav?.prev.onclick();
    contractOk("dirty merge : 1/1 montre l'after disque, pas le buffer fusionné",
      nav?.count.textContent === "1 / 1" && h.cm._v === disk,
      JSON.stringify({ count: nav?.count.textContent, buffer: h.cm._v }));
    h.tag.onclick();
    contractOk("dirty merge : quitter 1/1 restaure le buffer fusionné", h.cm._v === merged, h.cm._v);
  }
  {
    const base = "meme ligne avant\ncontexte commun\n";
    const mine = "ma version locale\ncontexte commun\n";
    const disk = "version externe concurrente\ncontexte commun\n";
    const h = makeModuleHarness({ headText: base });
    h.cm._v = mine;
    h.dv.push(base, disk, { source: "external-conflict", status: "pending-conflict" });
    await sleep(0);
    assertPersistedInterventions("journal external-conflict pending", h, [
      { before: base, after: disk, source: "external-conflict", status: "pending-conflict" },
    ]);
    h.tag.onclick();
    const nav = h.nav();
    nav?.prev.onclick();
    contractOk("pending conflict : 1/1 montre l'after externe sans l'appliquer au présent",
      nav?.count.textContent === "1 / 1" && h.cm._v === disk,
      JSON.stringify({ count: nav?.count.textContent, buffer: h.cm._v }));
    h.tag.onclick();
    contractOk("pending conflict : quitter 1/1 restaure le buffer local", h.cm._v === mine, h.cm._v);
  }

  // B11. deux actions opposées restent deux interventions, même si le diff
  // cumulatif contre la base est nul.
  {
    const base = "Texte de base qui doit revenir exactement.\n";
    const edited = "Texte temporairement modifie avant annulation.\n";
    const h = makeModuleHarness({ headText: base });
    h.cm._v = edited;
    h.dv.push(base, edited, { source: "user-save", status: "applied" });
    h.cm._v = base;
    h.dv.push(edited, base, { source: "user-save", status: "applied" });
    await sleep(0);
    assertPersistedInterventions("edit puis undo-to-base", h, [
      { before: base, after: edited, source: "user-save", status: "applied" },
      { before: edited, after: base, source: "user-save", status: "applied" },
    ]);
    h.tag.onclick();
    const nav = h.nav();
    const note = h.notes[h.notes.length - 1] || "";
    contractOk("undo-to-base : N=2", nav?.count.textContent === "tout · 2", nav?.count.textContent);
    contractOk("undo-to-base : tout a zéro changement net", /aucun changement de texte/.test(note), note);
  }

  // B11b. `restore` appartient au contrat du journal explicite.
  {
    const before = "texte courant avant restauration directe\n";
    const after = "texte cible restaure depuis un historique\n";
    const h = makeModuleHarness({ headText: before });
    h.cm._v = after;
    h.dv.push(before, after, { source: "restore", status: "applied" });
    await sleep(0);
    assertPersistedInterventions("journal restore direct sans flux UI", h, [
      { before, after, source: "restore", status: "applied" },
    ]);
  }

  // B12. classification des blancs dépendante du langage. Une frontière de
  // paragraphe LaTeX, l'indentation Python et le contenu verbatim sont sémantiques.
  // Seul le rewrap visuel d'un paragraphe de prose reste ignorable.
  {
    const before = "\\section{A}\nPremier paragraphe.\nSecond paragraphe.\n";
    const after = "\\section{A}\nPremier paragraphe.\n\nSecond paragraphe.\n";
    const h = makeModuleHarness({ filePath: "/x/blank.tex", headText: before });
    h.cm._v = after;
    h.dv.push(before, after, { source: "user-save", status: "applied" });
    await sleep(0);
    assertPersistedInterventions("ligne vide LaTeX significative", h, [
      { before, after, source: "user-save", status: "applied" },
    ]);
  }
  {
    const before = "if ready:\n    run_model()\n";
    const after = "if ready:\n  run_model()\n";
    const h = makeModuleHarness({ filePath: "/x/model.py", headText: before });
    h.cm._v = after;
    h.dv.push(before, after, { source: "user-save", status: "applied" });
    await sleep(0);
    assertPersistedInterventions("indentation Python significative", h, [
      { before, after, source: "user-save", status: "applied" },
    ]);
  }
  {
    const before = "\\begin{verbatim}\na b\n\\end{verbatim}\n";
    const after = "\\begin{verbatim}\na  b\n\\end{verbatim}\n";
    const h = makeModuleHarness({ filePath: "/x/verbatim.tex", headText: before });
    h.cm._v = after;
    h.dv.push(before, after, { source: "user-save", status: "applied" });
    await sleep(0);
    assertPersistedInterventions("blanc LaTeX verbatim significatif", h, [
      { before, after, source: "user-save", status: "applied" },
    ]);
  }
  {
    const before = "Ce paragraphe de prose est seulement\nreplie visuellement sur deux lignes.\n";
    const after = "Ce paragraphe de prose est\nseulement replie visuellement sur deux lignes.\n";
    const h = makeModuleHarness({ filePath: "/x/rewrap.tex", headText: before });
    h.cm._v = after;
    h.dv.push(before, after, { source: "user-save", status: "applied" });
    h.tag.onclick();
    contractOk("rewrap visuel de prose : aucune intervention, chrome stable",
      h.nav()?.count.textContent === "tout · 0" && h.posts.length === 0, JSON.stringify(h.posts));
  }
  {
    const latex = makeModuleHarness({ filePath: "/x/equivalence.tex" });
    const blankBefore = "Premier paragraphe.\nSecond paragraphe.\n";
    const blankAfter = "Premier paragraphe.\n\nSecond paragraphe.\n";
    contractOk("API equivalence : ligne vide LaTeX reste dirty",
      typeof latex.dv.isEquivalent === "function" && !latex.dv.isEquivalent(blankBefore, blankAfter));
    contractOk("API equivalence : rewrap prose LaTeX peut rester clean",
      typeof latex.dv.isEquivalent === "function"
        && latex.dv.isEquivalent("Une phrase longue repliee\nsur deux lignes.\n", "Une phrase longue\nrepliee sur deux lignes.\n"));
    const python = makeModuleHarness({ filePath: "/x/equivalence.py" });
    contractOk("API equivalence : indentation Python reste dirty",
      typeof python.dv.isEquivalent === "function"
        && !python.dv.isEquivalent("if ready:\n    run()\n", "if ready:\n  run()\n"));
  }

  // B13. Les textes isolés des tout premiers journaux restent dans la liste de
  // l'historique, sans compter parmi les interventions. (La reprise de ces
  // journaux se fait côté serveur : versions_journal.rs, et l'étage A.)
  {
    const orphan = "snapshot v1 reellement orphelin\n";
    const current = "buffer courant sans lien invente\n";
    const edited = "buffer courant sauvegarde ensuite\n";
    const h = makeModuleHarness({
      headText: current,
      server: journalOf(null, [], null, {snapshots: [{text: orphan, ts: 42, label: "session 1"}]}),
    });
    h.cm._v = current;
    h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    h.tag.onclick();
    const count = h.nav()?.count.textContent;
    if(h.dv.isShown()) h.tag.onclick();
    h.cm._v = edited;
    h.dv.push(current, edited, {source: "user-save", status: "applied"});
    await sleep(0);
    assertPersistedInterventions("texte isolé d'un premier journal", h, [
      {before: current, after: edited, source: "user-save", status: "applied"},
    ], [{text: orphan, ts: 42}]);
    contractOk("texte isolé : N=0 avant push", count === "tout · 0", count);
    while(!h.historyRows().length) await h.historyButton().onclick();
    contractOk("texte isolé : consultable dans la liste de l'historique",
      h.historyRows().some((row) => row.querySelector(".msg")?.textContent === "session 1"),
      JSON.stringify(h.historyRows().map((row) => row.querySelector(".msg")?.textContent)));
  }

  // B14. Ce qu'une page fermée n'a pas eu le temps d'envoyer revient de son
  // brouillon, se range par date parmi les pas du serveur, et part.
  {
    const pre = "etat prehistorique\n", base = "base partagee\n", a = "etat a\n", b = "etat b\n";
    const current = "etat local le plus recent\n", next = "etat runtime suivant\n";
    const shared = step("shared-20", a, b, 20);
    const h = makeModuleHarness({
      headText: pre,
      draft: draftOf(null, (journal) => {
        for (const it of [step("local-10", base, a, 10), shared, step("local-30", b, current, 30)]) saveStep(journal, it);
      }),
      server: journalOf(pre, [step("server-5", pre, base, 5, "legacy"), shared], b, {currentTs: 20}),
    });
    h.cm._v = current;
    h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    h.tag.onclick();
    const count = h.nav()?.count.textContent;
    if(h.dv.isShown()) h.tag.onclick();
    h.cm._v = next;
    h.dv.push(current, next, {source: "user-save", status: "applied"});
    await sleep(0);
    const saved = persistedInterventions(h);
    contractOk("brouillon d'une page fermée : ses pas se rangent par date, sans doublon",
      count === "tout · 4" && saved.length === 5 && h.storage.size === 0
        && saved.slice(0, 4).map((it) => it.id).join(",") === "server-5,local-10,shared-20,local-30",
      JSON.stringify({count, ids: saved.map((it) => it.id)}));
  }
  {
    const base = "base autorite serveur\n", local = "etat local ancien\n";
    const server = "etat serveur reellement recent\n", next = "etat apres reconciliation serveur\n";
    const shared = step("shared-10", base, local, 10);
    const h = makeModuleHarness({
      headText: base,
      draft: draftOf(null, (journal) => saveStep(journal, shared)),
      server: journalOf(base, [shared, step("server-20", local, server, 20, "external-reload")], server, {currentTs: 20}),
    });
    h.cm._v = server;
    h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    h.tag.onclick();
    const count = h.nav()?.count.textContent;
    if(h.dv.isShown()) h.tag.onclick();
    h.cm._v = next;
    h.dv.push(server, next, {source: "user-save", status: "applied"});
    await sleep(0);
    const saved = persistedInterventions(h);
    contractOk("brouillon plus vieux que le serveur : aucun rattrapage inventé",
      count === "tout · 2" && saved.slice(0, 2).map((it) => it.id).join(",") === "shared-10,server-20" && saved.length === 3,
      JSON.stringify({count, ids: saved.map((it) => it.id)}));
  }
  {
    const base = "base egalite autorite\n", sharedAfter = "etat partage\n";
    const local = "last local a egalite\n", server = "last serveur a egalite\n";
    const next = "etat suivant egalite\n";
    const shared = step("eq-shared", base, sharedAfter, 10);
    const h = makeModuleHarness({
      headText: base,
      draft: draftOf(null, (journal) => { saveStep(journal, shared); saveStep(journal, step("eq-local", sharedAfter, local, 20)); }),
      server: journalOf(base, [shared, step("eq-server", sharedAfter, server, 20, "external-reload")], server, {currentTs: 20}),
    });
    h.cm._v = local;
    h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    h.tag.onclick();
    const count = h.nav()?.count.textContent;
    if(h.dv.isShown()) h.tag.onclick();
    h.cm._v = next;
    h.dv.push(local, next, {source: "user-save", status: "applied"});
    await sleep(0);
    const saved = persistedInterventions(h);
    contractOk("même milliseconde : l'état local fait foi, l'ordre ne bouge pas",
      count === "tout · 3" && saved.slice(0, 3).map((it) => it.id).join(",") === "eq-shared,eq-local,eq-server",
      JSON.stringify({count, ids: saved.map((it) => it.id)}));
  }

  // B15. Le dernier texte connu du fichier est celui du disque, même quand
  // l'éditeur en montre un autre : après un conflit ou une fusion, la page
  // rouverte ne prend pas la version de l'agent pour une nouvelle écriture.
  {
    const base = "base avant conflit\n";
    const mine = "buffer local non applique\n";
    const disk = "after externe pending\n";
    const h = makeModuleHarness({headText: base});
    h.cm._v = mine;
    h.dv.push(base, disk, {source: "external-conflict", status: "pending-conflict"});
    const payload = persistedState(h);
    contractOk("conflit : le dernier texte connu est celui du fichier",
      payload.last === disk && payload.interventions[0]?.after === disk,
      JSON.stringify(payload));
    const merged = "buffer local non applique et after externe\n";
    const fused = makeModuleHarness({headText: base, getSaved: () => disk});
    fused.cm._v = merged;
    fused.dv.push(mine, merged, {source: "external-merge", status: "applied"});
    contractOk("fusion : le dernier texte connu est celui du fichier",
      persistedState(fused).last === disk && persistedInterventions(fused)[0]?.after === merged,
      JSON.stringify(persistedState(fused)));
    h.tag.onclick();
    h.nav()?.prev.onclick();
    const timelineTitle = h.nav()?.count.title || "";
    const hist = h.historyButton();
    if(hist) await hist.onclick();
    if(hist && !h.historyRows().length) await hist.onclick();
    const historyMessage = h.historyRows()[0]?.querySelector(".msg")?.textContent || "";
    contractOk("pending conflict affiche source et statut non applique dans timeline et historique",
      /external-conflict/.test(timelineTitle) && /non appliqu/.test(timelineTitle)
        && /external-conflict/.test(historyMessage) && /non appliqu/.test(historyMessage),
      JSON.stringify({timelineTitle, historyMessage}));
  }

  // B16b. ⌘S AVANT le premier restore (dans les 300 ms du chargement) alors
  // qu'une AUTRE vue du même fichier a laissé son brouillon dans le
  // localStorage, partagé par l'origine : rien ne se perd, ni d'un côté ni de
  // l'autre (diff.spec « two open pages », 2026-10-18).
  {
    const base = "base deux vues\n", mine = "edition de cette vue avant restore\n", theirs = "edition de l'autre vue\n";
    const server = journalOf(base, [], base, {revision: 1});
    const h = makeModuleHarness({headText: base, server, syncTimeoutMax: 399,
      draft: draftOf(server, (journal) => saveStep(journal, step("autre-vue", base, theirs, 5)))});
    h.cm._v = mine;
    h.dv.push(base, mine, {source: "user-save", status: "applied"});
    h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    h.runTimers(400);
    await sleep(0); await sleep(0); await sleep(0);
    const appends = h.posts.flatMap((post) => post.ops || []).filter((op) => op.type === "append");
    contractOk("push avant le premier restore : les pas des deux vues partent",
      h.posts.length === 1 && h.posts[0].expectedRevision === 1
        && appends.map((op) => op.intervention.toHash).join() === [theirs, mine].map(sha256).join()
        && persistedInterventions(h).map((it) => it.after).join("") === theirs + mine,
      JSON.stringify({posts: h.posts, notes: h.notes}));
  }

  // B16c. Deux vues ouvertes enregistrent ensemble : chacune n'envoie que ce
  // qu'elle a écrit. Elles partageaient un brouillon, et chacune renvoyait
  // aussi le travail de l'autre : un refus et une révision de trop.
  {
    const base = "base deux vues ouvertes\n", storage = new Map(), server = journalOf(base, [], base, {revision: 1});
    const views = ["edition de gauche\n", "edition de droite\n"].map((text) => ({text, h: makeModuleHarness({headText: base, server, storage})}));
    for (const {h} of views) { h.cm._v = base; h.ctx.__tick(); }
    await sleep(0); await sleep(0); await sleep(0);
    for (const {h, text} of views) { h.cm._v = text; h.dv.push(base, text, {source: "user-save", status: "applied"}); }
    for (let i = 0; i < 6; i++) await sleep(0);
    const sent = views.map(({h}) => [...new Set(h.posts.flatMap((post) => post.ops)
      .filter((op) => op.type === "append").map((op) => op.intervention.toHash))].join());
    contractOk("deux vues ouvertes : chacune n'envoie que son travail",
      sent.join(" ") === views.map(({text}) => sha256(text)).join(" ") && server.steps.length === 2 && storage.size === 0,
      JSON.stringify({sent, steps: server.steps, left: [...storage.keys()]}));
  }
  // B16d. Plusieurs pages fermées avant la réponse du serveur : la suivante
  // reprend tout, et ne laisse rien derrière. Un brouillon d'un autre fichier,
  // même au nom voisin, n'est pas touché.
  {
    const base = "base pages fermees\n", server = journalOf(base, [], base, {revision: 1});
    const left = ["premiere page\n", "seconde page\n"].map((text, i) =>
      draftOf(server, (journal) => saveStep(journal, step("fermee-" + i, base, text, i + 1))));
    const storage = new Map([["texDiffV1:/x/m.tex", "journal d'une vieille version"], ["texDiffV1:/x/m.tex#aa", left[0]],
      ["texDiffV1:/x/m.tex#bb", left[1]], ["texDiffV1:/x/m.tex.bak#cc", "autre fichier"], ["ailleurs", "rien à voir"]]);
    const h = makeModuleHarness({headText: base, server, storage});
    h.cm._v = "seconde page\n"; h.ctx.__tick();
    for (let i = 0; i < 6; i++) await sleep(0);
    contractOk("pages fermées : la suivante reprend tous leurs brouillons",
      server.steps.map((it) => it.id).join() === "fermee-0,fermee-1"
        && [...storage.keys()].join() === "texDiffV1:/x/m.tex.bak#cc,ailleurs",
      JSON.stringify({steps: server.steps, left: [...storage.keys()]}));
  }

  // B16. Si un push arrive pendant le GET initial, sa réponse est plus fraîche :
  // celle du GET ne peut ni doubler l'action ni inverser le journal.
  {
    let answer;
    const restoreGate = new Promise((resolve) => { answer = resolve; });
    const base = "base course get\n";
    const edited = "edition runtime pendant get\n";
    const final = "edition suivante ordonnee\n";
    const h = makeModuleHarness({headText: base, restoreGate});
    h.cm._v = base;
    h.ctx.__tick();
    h.cm._v = edited;
    h.dv.push(base, edited, {source: "user-save", status: "applied"});
    await sleep(0);
    answer();
    await sleep(0); await sleep(0); await sleep(0);
    h.tag.onclick();
    const count = h.nav()?.count.textContent;
    if(h.dv.isShown()) h.tag.onclick();
    h.cm._v = final;
    h.dv.push(edited, final, {source: "user-save", status: "applied"});
    await sleep(0);
    const saved = persistedInterventions(h);
    contractOk("push pendant GET ignore la reponse stale sans doublon ni inversion",
      count === "tout · 1" && saved.length === 2
        && saved[0].before === base && saved[0].after === edited
        && saved[1].before === edited && saved[1].after === final
        && h.posts.map((post) => post.expectedRevision).join() === "0,1",
      JSON.stringify({count, saved, posts: h.posts.map((post) => post.expectedRevision)}));
  }

  // B17. 409 : une autre vue du même fichier a écrit entre-temps. Son état est
  // repris, et ce que nous avons écrit repart à la suite.
  {
    const base = "base concurrence\n", remote = "etat page distante\n", local = "etat page locale\n";
    const h = makeModuleHarness({headText: base, server: journalOf(base, [], base), onPost: ({server, count}) => {
      if (count === 1) otherView(server, (journal) => saveStep(journal, step("remote-1", base, remote, 10, "external-reload")));
    }});
    h.cm._v = local;
    h.dv.push(base, local, {source: "user-save", status: "applied"});
    await sleep(0); await sleep(0); await sleep(0);
    const retry = h.posts[1];
    contractOk("409 retry unique utilise revision serveur et garde pending local",
      h.posts.length === 2 && retry?.expectedRevision === 1
        && persistedInterventions(h).some((it) => it.id === "remote-1")
        && persistedInterventions(h).some((it) => it.before === base && it.after === local),
      JSON.stringify(h.posts));
  }
  // B17b. Deux vues qui enregistrent ensemble peuvent se croiser plusieurs
  // fois (problème 20 de l'audit du 2026-10-18, docs/TESTS_INSTABLES.md).
  {
    const base = "base double conflit\n", texts = [base, "etat distant un\n", "etat distant deux\n"];
    const local = "etat local double conflit\n";
    const h = makeModuleHarness({headText: base, server: journalOf(base, [], base), onPost: ({server, count}) => {
      if (count < 3) otherView(server, (journal) => saveStep(journal, step(`remote-${count}`, texts[count - 1], texts[count], 9 + count)));
    }});
    h.cm._v = local;
    h.dv.push(base, local, {source: "user-save", status: "applied"});
    await sleep(0); await sleep(0); await sleep(0); await sleep(0);
    const appended = (post) => (post?.ops || []).filter((op) => op.type === "append")
      .map((op) => op.intervention.toHash);
    contractOk("deux 409 de suite : nouvelle fusion puis reprise acquittée",
      h.posts.map((post) => post.expectedRevision).join() === "0,1,2"
        && appended(h.posts[2]).join() === sha256(local)
        && h.notes.length === 0
        && persistedInterventions(h).map((it) => it.after).join("") === texts[1] + texts[2] + local,
      JSON.stringify({posts: h.posts.map((post) => post.expectedRevision), notes: h.notes}));
  }
  {
    // … et une vue qui écrit sans arrêt ne fait ni boucler ni renoncer : on
    // attend, on le dit au deuxième essai manqué, et tout finit par passer.
    const base = "base conflit sans fin\n", local = "etat local sans fin\n";
    let busy = true;
    const h = makeModuleHarness({headText: base, server: journalOf(base, [], base), onPost: ({server, count}) => {
      if (busy) otherView(server, (journal) => journal.setCurrent(`etat distant ${count}\n`, count));
    }});
    const settle = async () => { for (let i = 0; i < 12; i++) await sleep(0); };
    h.cm._v = local;
    h.dv.push(base, local, {source: "user-save", status: "applied"});
    await settle();
    contractOk("409 sans fin : un essai se borne à cinq envois, sans rien dire",
      h.posts.length === 5 && h.notes.length === 0, JSON.stringify({posts: h.posts.length, notes: h.notes}));
    h.runTimers(); await settle();
    contractOk("409 sans fin : le deuxième essai manqué se voit",
      h.posts.length === 10 && /non enregistré/.test(h.notes.at(-1)), JSON.stringify({posts: h.posts.length, notes: h.notes}));
    busy = false;
    h.runTimers(); await settle();
    contractOk("409 sans fin : tout finit par passer, et le message s'efface",
      h.notes.at(-1) === "" && h.server.steps.length === 1 && h.storage.size === 0,
      JSON.stringify({posts: h.posts.length, notes: h.notes}));
  }

  // B20. Serveur coupé ou en erreur (2026-12-23) : le pas attend dans le
  // navigateur, repart tout seul, et une coupure brève ne dit rien.
  {
    const base = "base coupure\n", local = "ecrit pendant la coupure\n";
    const h = makeModuleHarness({headText: base, server: journalOf(base, [], base),
      onPost: ({count}) => ["coupure", {status: 500, body: {ok: false, error: "disque plein"}}][count - 1]});
    h.cm._v = local;
    h.dv.push(base, local, {source: "user-save", status: "applied"});
    await sleep(0);
    contractOk("serveur coupé : le pas reste dans le navigateur, sans message",
      h.server.steps.length === 0 && h.notes.length === 0 && persistedInterventions(h)[0]?.after === local,
      JSON.stringify({notes: h.notes, saved: persistedInterventions(h)}));
    h.runTimers(); await sleep(0);
    contractOk("serveur coupé : le deuxième échec se voit", /non enregistré/.test(h.notes.at(-1)), JSON.stringify(h.notes));
    h.runTimers(); await sleep(0);
    contractOk("serveur revenu : le pas est gardé, le message et le brouillon s'effacent",
      h.server.steps.length === 1 && h.notes.at(-1) === "" && h.storage.size === 0,
      JSON.stringify({notes: h.notes, posts: h.posts.length}));
  }
  // B21. Un pas que le serveur refuse pour de bon est mis de côté, et dit ; les
  // suivants s'enregistrent (avant : plus rien n'était gardé, sans un mot).
  {
    const base = "base refus\n", local = "pas refuse\n", next = "pas suivant\n";
    const h = makeModuleHarness({headText: base, server: journalOf(base, [], base), onPost: ({payload}) =>
      payload.ops.some((op) => op.intervention?.toHash === sha256(local))
        ? {status: 400, body: {ok: false, error: "bad request: invalid intervention"}} : undefined});
    h.cm._v = local;
    h.dv.push(base, local, {source: "user-save", status: "applied"});
    await sleep(0); await sleep(0); await sleep(0);
    contractOk("pas refusé : il est mis de côté et dit",
      h.notes.filter((note) => /non enregistrée/.test(note)).length === 1, JSON.stringify(h.notes));
    h.cm._v = next;
    h.dv.push(local, next, {source: "user-save", status: "applied"});
    await sleep(0); await sleep(0); await sleep(0);
    contractOk("pas refusé : le suivant s'enregistre",
      h.server.steps.length === 1 && h.server.text(h.server.steps[0].toHash) === next && h.storage.size === 0,
      JSON.stringify({steps: h.server.steps, notes: h.notes}));
  }
  // B22. Fichier hors du projet : le serveur ne garde rien. L'historique vit le
  // temps de la page, sans envoi, sans brouillon, sans message.
  {
    const base = "base hors projet\n", local = "edition hors projet\n";
    const server = new FakeVersions("/x/m.tex");
    server.state = () => ({ok: false});
    const h = makeModuleHarness({headText: base, server});
    h.cm._v = base;
    h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    h.cm._v = local;
    h.dv.push(base, local, {source: "user-save", status: "applied"});
    await sleep(0);
    contractOk("hors du projet : le pas compte, rien ne part, rien ne reste",
      h.nav()?.count.textContent === "tout · 1" && h.posts.length === 0 && h.storage.size === 0 && h.notes.length === 0,
      JSON.stringify({count: h.nav()?.count.textContent, posts: h.posts, notes: h.notes}));
  }
  {
    // Même identifiant sous un autre contenu, autre texte de départ : le
    // serveur fait foi, et la suite s'enregistre (avant : arrêt définitif).
    const base = "base locale\n", otherBase = "base du serveur\n", local = "contenu local\n", remote = "contenu remote\n";
    const next = "edition suivante\n";
    const h = makeModuleHarness({headText: null,
      server: journalOf(otherBase, [step("same-id", otherBase, remote, 10)], remote, {currentTs: 10, revision: 1}),
      draft: draftOf(null, (journal) => { journal.anchorAt(base, {ts: 1}); saveStep(journal, step("same-id", base, local, 20)); }),
    });
    h.cm._v = local; h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    h.cm._v = next;
    h.dv.push(local, next, {source: "user-save", status: "applied"});
    await sleep(0); await sleep(0);
    const saved = persistedInterventions(h);
    contractOk("journal du serveur différent : il fait foi, la suite s'enregistre",
      saved.map((it) => it.after).join("") === remote + next && h.server.text(h.server.base.hash) === otherBase
        && h.storage.size === 0 && !h.notes.some((note) => /conflit|arrêtée|non enregistré/.test(note)),
      JSON.stringify({saved, notes: h.notes}));
  }
  {
    const base = "base pending restart\n", current = "intervention locale non acquittee\n";
    const server = journalOf(base, [], base);
    const h = makeModuleHarness({headText: base, server,
      draft: draftOf(server, (journal) => saveStep(journal, step("local-pending-restart", base, current, 10)))});
    h.cm._v = current; h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    const appends = h.posts.flatMap((post) => post.ops || []).filter((op) => op.type === "append");
    contractOk("restart programme flush des ids locaux non acquittes",
      appends.length === 1 && appends[0].intervention.id === "local-pending-restart" && h.storage.size === 0,
      JSON.stringify(h.posts));
  }
  {
    const base = "base quarante-cinq\n";
    const states = [base];
    const entries = [];
    for(let i = 1; i <= 45; i += 1){
      states.push(`etat exact ${i} sur quarante-cinq\n`);
      entries.push(step(`nav-${String(i).padStart(2, "0")}`, states[i - 1], states[i], i, "user-save",
        i === 20 ? "pending-conflict" : "applied"));
    }
    const h = makeModuleHarness({headText: null, server: journalOf(base, entries, states[45], {revision: 3})});
    h.cm._v = states[45]; h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    h.tag.onclick(); const nav = h.nav();
    const allOk = nav?.count.textContent === "tout · 45";
    nav?.prev.onclick();
    const lastOk = nav?.count.textContent === "45 / 45" && h.cm._v === states[45];
    for(let i = 0; i < 25; i++) nav?.prev.onclick();
    const middleOk = nav?.count.textContent === "20 / 45" && h.cm._v === states[20]
      && /pending-conflict/.test(nav?.count.title || "");
    for(let i = 0; i < 19; i++) nav?.prev.onclick();
    contractOk("45 interventions reload garde N navigation exacte et status",
      allOk && lastOk && middleOk && nav?.count.textContent === "1 / 45" && h.cm._v === states[1],
      JSON.stringify({count: nav?.count.textContent, buffer: h.cm._v, title: nav?.count.title}));
  }

  // B17c. Un pas sans date (très vieux journal) reste sans date, donc non
  // filtrable par la date Git : zéro inventerait un passé et le ferait disparaître.
  {
    const base = "base legacy sans timestamp\n";
    const after = "after legacy valide\n";
    const final = "nouvelle action apres legacy\n";
    const h = makeModuleHarness({
      headText: base,
      headTs: Math.floor(Date.now() / 1000) - 60,
      server: journalOf(base, [step("sans-date", base, after, null, "legacy")], after),
    });
    h.cm._v = after;
    h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    h.tag.onclick();
    const count = h.nav()?.count.textContent;
    if(h.dv.isShown()) h.tag.onclick();
    h.cm._v = final;
    h.dv.push(after, final, {source: "user-save", status: "applied"});
    const saved = persistedInterventions(h);
    contractOk("pas sans date : visible sous base Git",
      count === "tout · 1" && saved[0]?.source === "legacy" && saved[0]?.ts === null,
      JSON.stringify({count, saved}));
  }

  // B18. En LaTeX, commandes et frontières structurelles restent exactes;
  // seul l'artefact d'un unique retour terminal peut être ignoré.
  {
    const before = "\\item A\n\\item B\n";
    const after = "\\item A \\item B\n";
    const h = makeModuleHarness({filePath: "/x/list.tex", headText: before});
    h.cm._v = after;
    h.dv.push(before, after, {source: "user-save", status: "applied"});
    contractOk("frontiere de lignes entre commandes LaTeX significative",
      persistedInterventions(h).length === 1,
      JSON.stringify(h.posts));
  }
  {
    const before = "Paragraphe terminal.\n";
    const after = "Paragraphe terminal.\n\n";
    const h = makeModuleHarness({filePath: "/x/trailing.tex", headText: before});
    h.cm._v = after;
    h.dv.push(before, after, {source: "user-save", status: "applied"});
    contractOk("ligne blanche terminale LaTeX significative",
      persistedInterventions(h).length === 1,
      JSON.stringify(h.posts));
  }
  {
    const h = makeModuleHarness({filePath: "/x/final-newline.tex", headText: "Texte sans retour"});
    h.cm._v = "Texte sans retour\n";
    h.dv.push("Texte sans retour", "Texte sans retour\n", {source: "user-save", status: "applied"});
    contractOk("artefact du retour terminal unique reste ignorable", h.posts.length === 0, JSON.stringify(h.posts));
  }

  // B19. La base suit le dépôt. `gitBase` saute les commits « auto: » : un
  // nouveau sha SIGNIFIE un vrai commit — ce qui vient d'y entrer quitte le
  // cumul « tout » et le ruban. Le texte de départ du journal, lui, ne bouge
  // jamais.
  {
    const now = Math.floor(Date.now() / 1000);
    const base = "alpha original avec beaucoup de contexte stable entre les zones\nomega original fin\n";
    const s1 = base.replace("alpha original", "alpha premiere edition");
    const s2 = s1.replace("omega original", "omega seconde edition");
    const s3 = s2.replace("contexte stable", "contexte retouche");
    const h = makeModuleHarness({
      headText: base, headTs: now - 600,
      server: journalOf(base, [step("b19-1", base, s1, (now - 500) * 1000), step("b19-2", s1, s2, (now - 400) * 1000)], s2),
    });
    h.cm._v = s2;
    h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    const before = h.nav()?.count.textContent;
    const anchorBefore = h.server.base.hash;
    // commit significatif de s2 (le jalon du bouton commit), puis une sauvegarde
    h.setHead(s2, now - 100, "c0ffee1");
    h.cm._v = s3;
    h.dv.push(s2, s3, {source: "user-save", status: "applied"});
    await sleep(0); await sleep(0);
    const after = h.nav()?.count.textContent;
    const anchorAfter = h.server.base.hash;
    const saved = persistedInterventions(h);
    contractOk("base git avancee purge le cumul des interventions committees",
      before === "tout · 2" && after === "tout · 1"
        && anchorBefore === anchorAfter && saved.length === 3,
      JSON.stringify({before, after, anchor: anchorBefore === anchorAfter, saved: saved.length,
        note: h.notes[h.notes.length - 1]}));
  }
  // B19b. Sans nouveau commit (même sha), un simple rafraîchissement du texte
  // HEAD ne déplace RIEN : la base d'une session ne bouge que sur un commit.
  {
    const now = Math.floor(Date.now() / 1000);
    const base = "alpha original avec beaucoup de contexte stable entre les zones\nomega original fin\n";
    const s1 = base.replace("alpha original", "alpha premiere edition");
    const s2 = s1.replace("omega original", "omega seconde edition");
    const h = makeModuleHarness({headText: base, headTs: now - 60});
    h.cm._v = base;
    h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    h.cm._v = s1;
    h.dv.push(base, s1, {source: "user-save", status: "applied"});
    h.setHead(s1, now + 60); // même sha : aucun commit n'a eu lieu
    h.cm._v = s2;
    h.dv.push(s1, s2, {source: "user-save", status: "applied"});
    await sleep(0); await sleep(0);
    h.tag.onclick();
    const count = h.nav()?.count.textContent;
    const note = h.notes[h.notes.length - 1] || "";
    contractOk("base Git immuable sans nouveau commit",
      count === "tout · 2" && /· 2 modifications /.test(note),
      JSON.stringify({count, note}));
  }
}

// --------------------------------------- C. contrats des surfaces TypeScript
function extract(src: string, startRe, endMarker, what) {
  const m = src.match(startRe);
  if (!m) throw new Error(`extraction impossible (${what}) — le test doit être mis à jour`);
  const start = m.index;
  const end = src.indexOf(endMarker, start);
  if (end < 0) throw new Error(`fin d'extraction introuvable (${what})`);
  return src.slice(start, end + endMarker.length);
}

function sourceBlock(src, startMarker, endMarker: string, what: string) {
  const start = src.indexOf(startMarker);
  if (start < 0) throw new Error(`début de bloc introuvable (${what})`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  if (end < 0) throw new Error(`fin de bloc introuvable (${what})`);
  return src.slice(start, end);
}

function reEscape(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function callCarriesMeta(block: string, callee: string, before: string, after: string, source: string, status: string) {
  const calls = [...block.matchAll(new RegExp(
    `${reEscape(callee)}\\s*\\(\\s*${reEscape(before)}\\s*,\\s*${reEscape(after)}\\s*,\\s*(\\{[^{}]*\\})\\s*\\)`,
    "g",
  ))];
  return calls.some((call) => new RegExp(`\\bsource\\s*:\\s*["']${reEscape(source)}["']`).test(call[1])
    && new RegExp(`\\bstatus\\s*:\\s*["']${reEscape(status)}["']`).test(call[1]));
}

function editorCallSiteTests() {
  const specs = [
    {
      name: "latex_studio",
      src: fs.readFileSync(path.join(GALLERY, "src", "studio", "surfaces", "latex.ts"), "utf8"),
      callee: "diff.push",
      start: "const ensureSession =",
      end: "const initializeEditor =",
    },
    {
      name: "code_editor",
      src: fs.readFileSync(path.join(GALLERY, "src", "studio", "surfaces", "code.ts"), "utf8"),
      callee: "diff.push",
      start: "const ensureSession =",
      end: "const initializeEditor =",
    },
  ];

  for (const spec of specs) {
    const session = sourceBlock(spec.src, spec.start, spec.end, `${spec.name} document session`);
    contractOk(`${spec.name} call site user-save/applied`,
      callCarriesMeta(session, spec.callee, "event.previousText", "event.snapshot.text", "user-save", "applied"));
    contractOk(`${spec.name} call site external-reload/applied`,
      callCarriesMeta(session, spec.callee, "event.previousText", "event.snapshot.text", "external-reload", "applied"));
    // Audit 2026-10-18, problème 4 : un tampon modifié n'est jamais remplacé
    // par la version disque. L'ancienne politique (« always » pour le code,
    // « reload » au 409 pour les deux) rechargeait par-dessus les retouches.
    // La politique reste explicite au site d'appel ; la fusion vient du
    // module partagé (core/disk_merge.ts), jamais d'un applyPatch local.
    contractOk(`${spec.name} politique explicite : tampon modifié jamais remplacé`,
      /externalReload:\s*["']when-clean["']/.test(session)
      && /conflictPolicy:\s*["']merge["']/.test(session)
      && !/conflictPolicy:\s*["']reload["']|externalReload:\s*["']always["']/.test(session)
      && /createDiskMerge\(/.test(spec.src)
      && !/Diff\.applyPatch|conflictGuard/.test(session));
    contractOk(`${spec.name} conflit : version disque versée à l'historique`,
      callCarriesMeta(session, spec.callee, "event.previousText", "event.snapshot.text", "external-conflict", "applied"));
  }
  contractOk("latex_studio composes the shared typed diff controller",
    /diff\s*=\s*createStudioDiffController\s*\(/.test(specs[0].src));
}

function commitComposerContractTests() {
  // Le parseur/compositeur du message de commit IA vit côté serveur Rust
  // (git.rs : parse_editor_commit_message, editor_commit_message_prompts) et
  // y est testé (editor_commit_*). Ici : seulement le contrat de l'UI.
  const src = fs.readFileSync(path.join(ASSETS, "diff_versions.js"), "utf8");
  const block = sourceBlock(src, "// ---- commit rapide du fichier courant", "function updateCommitBtn", "commit UI");
  contractOk("commit UI utilise les classes Atelier", /id\s*=\s*["']dvCommitPop["']/.test(block)
    && /dvCommitBtn dvCommitAi/.test(block) && /dvCommitBtn dvCommitDo/.test(block));
  contractOk("commit UI sans ancienne palette bleue inline", !/background:rgba\(24,27,34/.test(block)
    && !/border:1px solid #3a4150/.test(block));
  contractOk("commit UI génération explicite sans message auto", !/const auto\s*=/.test(block)
    && /Génération…/.test(block));
  contractOk("commit UI réserve la largeur de génération sans déborder",
    /\.dvCommitFoot\{display:grid;grid-template-columns:minmax\(0,1fr\) auto/.test(src)
    && /\.dvCommitHint\{min-width:0;overflow:hidden;text-overflow:ellipsis/.test(src)
    && /\.dvCommitAi\{min-width:108px/.test(src));

  const latex = fs.readFileSync(path.join(ASSETS, "latex_studio.html"), "utf8");
  const latexCss = fs.readFileSync(path.join(ASSETS, "latex_studio.css"), "utf8");
  const latexAnnotations = fs.readFileSync(path.join(GALLERY, "src", "studio", "features", "latex", "annotations.ts"), "utf8");
  const latexReading = fs.readFileSync(path.join(GALLERY, "src", "studio", "features", "latex", "reading.ts"), "utf8");
  const latexStatus = fs.readFileSync(path.join(GALLERY, "src", "studio", "features", "latex", "status_bar.ts"), "utf8");
  const diffController = fs.readFileSync(path.join(GALLERY, "src", "studio", "core", "diff_controller.ts"), "utf8");
  contractOk("commentaire LaTeX utilise une largeur extérieure responsive",
    /\.atelier-note\{[^}]*box-sizing:border-box;[^}]*max-width:calc\(100vw - 16px\)/s.test(fs.readFileSync(path.join(ASSETS,"annotation_ui.css"),"utf8")));
  // --surface-hover est un voile translucide (6 % d'encre) : pris seul comme fond de survol,
  // il laisse voir la page blanche du PDF sous le bouton de la bulle de sélection.
  contractOk("survol de la bulle de sélection reste opaque",
    /--selection-hover:color-mix\(in srgb,var\(--selection-ink\) \d+%,var\(--selection-surface\)\)/.test(fs.readFileSync(path.join(ASSETS,"annotation_ui.css"),"utf8")));
  contractOk("commentaire LaTeX se place avec sa largeur réelle",
    /const width = options\.popover\.getBoundingClientRect\(\)\.width;/.test(latexAnnotations)
    && /win\.innerWidth - width - margin/.test(latexAnnotations)
    && !/innerWidth - 310/.test(latexAnnotations));
  contractOk("barre LaTeX retire complètement le mode Visuel",
    !/texvisual\.min\.js|id=["']visBtn["']|texVisMode|#texvis|classList\.contains\(["']visual["']/.test(latex + latexCss));
  contractOk("barre LaTeX conserve seulement Édition et Split dans le segment",
    /segment\.appendChild\(editButton\);\s*segment\.appendChild\(options\.splitButton\)/.test(latexReading)
    && !/appendChild\(visBtn\)/.test(latexReading));
  contractOk("barre LaTeX garde Rewrap visible en espace serré",
    /id=["']rewrapAllBtn["']/.test(latex)
    && !/tight2[^\n{]*#outlineBtn[^\n{]*#rewrapAllBtn/.test(latex));
  contractOk("barre LaTeX déplace Plan et Recherche dans Plus",
    /data-act=["']outline["']/.test(latex) && /data-act=["']find["']/.test(latex)
    && /action === ["']outline["']/.test(latexStatus) && /action === ["']find["']/.test(latexStatus));
  contractOk("état non sauvegardé reste près des modes sans déplacer la barre",
    /id=["']documentModes["'][^>]*>\s*<span id=["']ddot["']/.test(latex)
    && /#ddot\{position:absolute;display:none;[^}]*width:5px;height:5px;/s.test(latexCss)
    && /#documentModes\{position:relative\}/.test(latexCss)
    && /#documentModes #ddot\{[^}]*background:var\(--accent\)/.test(latexCss));
  // Bouton Compiler de l'onglet PDF (2026-08-24) : l'agent édite le .tex, le
  // PDF se recharge tout seul (veille mtime) — mais quand l'agent n'a pas
  // recompilé, il faut pouvoir le faire d'un clic depuis le PDF lui-même.
  const pdfViewer = fs.readFileSync(path.join(ASSETS, "pdf_viewer.html"), "utf8");
  contractOk("onglet PDF porte un bouton Compiler branché sur /compile",
    /id=["']compileBtn["']/.test(pdfViewer)
    && /fetch\(["']\/compile["'], *\{ *method: *["']POST["']/.test(pdfViewer)
    && /body: *JSON\.stringify\(\{path: *texPath\}\)/.test(pdfViewer));
  contractOk("bouton Compiler apparaît avec une valeur de display explicite",
    /compileBtn\.style\.display = ["']inline-flex["']/.test(pdfViewer));
  // Ouvert depuis la GALERIE, l'URL n'a pas de ?tex= (seul « PDF ↗ » du studio
  // en pose un) : c'est pourtant le chemin principal de Thierry. Le viewer
  // cherche donc un .tex frère du PDF avant de renoncer au bouton (2026-08-24).
  contractOk("sans ?tex=, le viewer cherche un .tex frère du PDF",
    /async function findTexSource\(\)/.test(pdfViewer)
    && /\.replace\(\/\\\.pdf\$\/i, *["']\.tex["']\)/.test(pdfViewer)
    && /\/statfile\?path=/.test(pdfViewer));
  // Un PDF recompilé pendant la fenêtre entre le chargement et le premier
  // sondage était silencieusement avalé : le premier tick posait la référence
  // au lieu de comparer à l'état du chargement (2026-08-24).
  contractOk("la référence mtime est posée AU CHARGEMENT, pas au premier sondage",
    /watched = await currentMtime\(\)/.test(pdfViewer));

  contractOk("compilation en cours verrouille le bouton et rend l'erreur LaTeX",
    /compileBtn\.disabled = true/.test(pdfViewer)
    && /j\.error/.test(pdfViewer)
    && /__reloadPdf/.test(pdfViewer));
  // Un PDF SANS source LaTeX (article Zotero, rapport téléchargé, figure
  // exportée) ne montre rien : findTexSource rend null, le bloc s'arrête.
  contractOk("PDF sans source LaTeX ou lecteur déjà fermé : aucun bouton",
    /const texPath = await findTexSource\(\);\s*\n\s*if\(!texPath \|\| readSignal\.aborted\) return;/.test(pdfViewer));
  // Icône seule (2026-08-24) : le libellé texte alourdissait la barre et
  // l'ancienne icône (flèche vers un plateau) disait « télécharger ».
  contractOk("bouton Compiler = icône seule, flèche circulaire, sans libellé",
    !/id=["']compileLabel["']/.test(pdfViewer)
    && /#compileBtn\{[^}]*width:26px;height:24px/s.test(pdfViewer)
    && !/<span id=["']compileLabel["']/.test(pdfViewer));
  contractOk("états du bouton portés par des classes CSS, jamais par du texte",
    // les trois états sont demandés…
    /etat\(["']busy["']/.test(pdfViewer)
    && /etat\(["']done["']/.test(pdfViewer)
    && /etat\(["']err["']/.test(pdfViewer)
    // …rendus par des règles CSS…
    && /#compileBtn\.busy svg\{animation:compileSpin/.test(pdfViewer)
    && /#compileBtn\.done\{color:var\(--accent/.test(pdfViewer)
    && /#compileBtn\.err::after\{/.test(pdfViewer)
    // …et jamais par du texte écrit dans la barre
    && !/compileBtn\.textContent/.test(pdfViewer));
  contractOk("l'animation d'attente respecte prefers-reduced-motion",
    /@media \(prefers-reduced-motion: reduce\)\{ #compileBtn\.busy svg\{animation:none/.test(pdfViewer));

  contractOk("instrument Git garde une empreinte fixe",
    /#dvNav\{display:inline-flex/.test(src)
    && /commitBtn\.disabled = blocks <= 0/.test(src)
    && /els\.restore\.disabled = !shown/.test(src)
    && !/navPill\.style\.display = on \? ["']inline-flex["'] : ["']none["']/.test(src));
}

async function latexStudioTests() {
  const src = fs.readFileSync(path.join(ASSETS, "latex_studio.html"), "utf8");

  // C1. rewrap : structure intacte, commentaires jamais fusionnés, prose refluée
  {
    const featureContext: Record<string, any> = {};
    vm.runInNewContext(fs.readFileSync(path.join(ASSETS, "latex_features.bundle.js"), "utf8"), featureContext);
    const createRewrapController = featureContext.AtelierStudioLatex.createRewrapController;
    const run = (linesArr: string[], IS_TEX = true, col = "50", ext?: undefined) => {
      let lines = [...linesArr];
      const cm: Record<string, any> = {
        lineCount: () => lines.length, getLine: (i: string|number) => lines[i],
        operation: (f) => f(), getCursor: () => ({ line: 0, ch: 0 }), setCursor(..._args) {},
        replaceRange(txt: string, from: { line: number; }, to: { line: number; }) { lines.splice(from.line, to.line - from.line + 1, ...txt.split("\n")); },
        getGutterElement: () => ({ offsetWidth: 40 }), getWrapperElement: () => ({ clientWidth: 600 }),
        defaultCharWidth: () => 8, somethingSelected: () => false, focus(..._args) {},
      };
      createRewrapController({
        editor: cm, isTex: IS_TEX, extension: ext ?? (IS_TEX ? "tex" : "py"),
        getWrapValue: () => col, setState: (..._args) => {},
        document: { addEventListener(..._args) {} }, button: { onclick: null },
      }).all();
      return lines;
    };
    let out = run([
      "\\documentclass{article}",
      "\\begin{document}",
      "Une phrase tres longue sans commentaire qui doit etre repliee a cinquante colonnes pour verifier le comportement normal du rewrap.",
      "\\end{document}",
    ]);
    ok("rewrap : structure intacte", out[0] === "\\documentclass{article}" && out[1] === "\\begin{document}"
      && out[out.length - 1] === "\\end{document}");
    ok("rewrap : prose repliée", Math.max(...out.map((l) => l.length)) <= 50, JSON.stringify(out));

    out = run(["\\usepackage{lineno} % line numbers for review et ce commentaire est long", "\\usepackage{natbib}"]);
    ok("rewrap : bloc avec % inline intouché", out.join("|").includes("% line numbers for review"));

    out = run(["% un long commentaire qui depasse la colonne de cinquante caracteres et doit etre replie", "% suite"]);
    ok("rewrap : bloc commentaire garde son préfixe", out.every((l) => l.startsWith("% ")));

    out = run(["x = compute(a, b, c) + call(un, deux, trois) + encore(quatre, cinq, six)"], false);
    ok("rewrap : code jamais fusionné", out.length === 1);

    // « # » n'est PAS un commentaire LaTeX : une typo Markdown ###{…} ne doit
    // jamais être traitée comme préfixe (espace injecté → # nu fatal au compile)
    out = run(["###{Sensibilite au seuil} avec du texte assez long pour forcer un repli de la ligne ici meme."]);
    ok("rewrap tex : ###{…} intact (pas un commentaire)", out.join(" ").includes("###{Sensibilite"), JSON.stringify(out));
    ok("rewrap tex : # jamais propagé en préfixe", out.slice(1).every((l) => !/^\s*#/.test(l)), JSON.stringify(out));
    // …mais # reste bien un préfixe de commentaire en Python
    out = run(["# un commentaire python tres long qui depasse la colonne de cinquante caracteres fixee"], false);
    ok("rewrap py : préfixe # préservé", out.length > 1 && out.every((l) => l.startsWith("# ")), JSON.stringify(out));
  }

  // C3. texPreflight : typos Markdown fatales attrapées avant latexmk
  {
    const featureContext: Record<string, any> = {};
    vm.runInNewContext(fs.readFileSync(path.join(ASSETS, "latex_features.bundle.js"), "utf8"), featureContext);
    const pf = featureContext.AtelierStudioLatex.texPreflight;
    let r = pf("texte normal\n###{Sensibilite au seuil}\nsuite\n");
    ok("preflight : ###{…} détecté à la bonne ligne", r && r.line === 2, JSON.stringify(r));
    r = pf("avant\n### Un titre markdown\n");
    ok("preflight : ### titre détecté", r && r.line === 2, JSON.stringify(r));
    r = pf("avant\n```\ncode\n```\n");
    ok("preflight : clôture ``` détectée", r && r.line === 2, JSON.stringify(r));
    ok("preflight : % ###… ignoré (commentaire)", pf("% ### plan de section en commentaire\n") === null);
    ok("preflight : #1 macro toléré", pf("\\newcommand{\\x}[1]{#1 en gras}\n") === null);
    ok("preflight : texte sain → null", pf("\\section{Intro}\nDu texte avec 50\\% et \\cite{a}.\n") === null);
  }

  // C4. autoForwardSync : forward-sync auto en split (curseur → PDF), gardé
  {
    // loadPdf journalise ses échecs via console.warn : les rendre visibles
    // pour que le harnais échoue sur la cause, pas sur un symptôme aval.
    const featureContext: import("node:vm").Context = { console: { error(..._args) {}, warn: (...a) => console.error("[loadPdf]", ...a.map(String)), log(..._args) {} } };
    vm.runInNewContext(fs.readFileSync(path.join(ASSETS, "latex_features.bundle.js"), "utf8"), featureContext);
    let now = 100000, requests = [], cursorLine = 5, lastTimer = 0;
    const timers = new Map<number, () => void>();
    const flush = () => { const t = [...timers.values()]; timers.clear(); t.forEach((f) => f()); };
    const right = {
      style: { display: "" }, scrollTop: 0, clientWidth: 900, clientHeight: 700,
      classList: { _s: new Set(), contains(c) { return this._s.has(c); }, add(c) { this._s.add(c); } },
      querySelectorAll: () => [], appendChild(..._args) {}, addEventListener(..._args) {},
    };
    const fakeWindow = {
      performance: {now: () => now}, parent: {} as Record<string, any>, devicePixelRatio: 1,
      setTimeout: (fn) => { timers.set(++lastTimer, fn); return lastTimer; }, clearTimeout: (id) => { timers.delete(id); }, addEventListener(..._args) {},
      fetch: async (_url, init: { body: string; }) => { requests.push(JSON.parse(init.body)); return {json: async () => ({page: 1, y: 2})}; },
    };
    const api = featureContext.AtelierStudioLatex.createLatexPdfSyncController({
      path: "main.tex", isPdfMode: false, getPdfPath: () => "main.pdf", getZoom: () => 1,
      getEditor: () => ({getCursor: () => ({line: cursorLine})}), right, marker: {style: {} as Record<string, any>},
      pdfjs: {getDocument: () => ({promise: Promise.resolve({numPages: 0, getPage(..._args) {}})})},
      channel: null, setState(..._args) {}, revealLine(..._args) {}, wallNow: () => now,
      document: {
        addEventListener(..._args) {},
        getElementById: () => null,
        // loadPdf (2026-09-14) monte un conteneur de mise en page hors écran
        // dans document.body puis le retire dans son finally : le faux
        // document doit offrir body.appendChild et remove() sur ses éléments.
        body: {appendChild(..._args) {}},
        createElement: () => ({style: {} as Record<string, any>, dataset: {} as Record<string, any>, scrollHeight: 0, setAttribute(..._args) {}, replaceChildren(..._args) {}, appendChild(..._args) {}, remove(..._args) {}, querySelectorAll: () => []}),
        createDocumentFragment: () => ({appendChild(..._args) {}, append(..._args) {}}),
        createTextNode: (text) => ({textContent: text}),
      }, window: fakeWindow,
    });
    cursorLine = 2; await api.loadPdf();
    ok("autosync : le PDF paraît au passage du curseur", requests.length === 1 && requests[0].line === 3);
    requests = []; cursorLine = 5; api.autoForwardSync(); flush();
    ok("autosync : navigation → forward silencieux", requests.length === 1 && requests[0].dir === "view");
    requests = []; api.autoForwardSync(); flush();
    ok("autosync : même ligne → pas de re-sync", requests.length === 0);
    cursorLine = 8; api.noteEdit(); requests = []; api.autoForwardSync(); flush();
    ok("autosync : frappe en cours → pas de sync", requests.length === 0);
    now += 500; cursorLine = 9; requests = []; api.autoForwardSync(); flush();
    ok("autosync : navigation après pause → sync", requests.length === 1);
    right.style.display = "none"; cursorLine = 12; requests = []; api.autoForwardSync(); flush();
    ok("autosync : PDF caché → pas de sync", requests.length === 0);
    right.style.display = ""; right.classList._s.add("reading"); cursorLine = 15; requests = []; api.autoForwardSync(); flush();
    ok("autosync : mode lecture → pas de sync", requests.length === 0);
  }

  // C2. texcFind : ré-ancrage exact + normalisé aux blancs
  {
    const featureContext: Record<string, any> = {};
    vm.runInNewContext(fs.readFileSync(path.join(ASSETS, "latex_features.bundle.js"), "utf8"), featureContext);
    const doc = "aaa\ntemperature moyenne\nbeta ensuite\nccc temperature moyenne beta fin\n";
    const cm: Record<string, any> = {
      indexFromPos: () => 0,
      posFromIndex: (i) => ({ _idx: i }),
    };
    const fn = featureContext.AtelierStudioLatex.findAnnotationRange;
    let r = fn(doc, { text: "temperature moyenne beta", from: { line: 0, ch: 0 } }, cm);
    ok("texcFind normalisé : trouvé à cheval sur \\n", r && doc.slice(r.from._idx, r.to._idx).replace(/\s+/g, " ") === "temperature moyenne beta",
      JSON.stringify(r));
    r = fn(doc, { text: "introuvable dans le doc", from: { line: 0, ch: 0 } }, cm);
    ok("texcFind : orphelin = null", r === null);
  }
}

// ------------------------------------------------ D. timeline d'interventions
// Une intervention (sauvegarde ou passage d'agent) = UNE entrée ‹ k/N ›, même
// si elle touche plusieurs mots. ‹ › remonte/redescend la timeline ; les vues
// historiques remplacent temporairement le buffer et le restaurent TOUJOURS.
async function timelineTests() {
  const base = "Premier paragraphe sur la neige alpha.\nDeuxieme sur la temperature beta.\nTroisieme sur l'albedo gamma.\n";
  const s1 = base.replace("la neige alpha", "la neige fraiche et poudreuse alpha");
  const s2 = s1.replace("la temperature beta", "la temperature moyenne estivale beta");
  const s3 = s2.replace("l'albedo gamma", "l'albedo de surface reduit gamma");

  const h = makeModuleHarness({ headText: base });
  await sleep(0); await sleep(0); // fetchHead + restoreVersions
  h.cm._v = s1; h.dv.push(base, s1);
  h.cm._v = s2; h.dv.push(s1, s2);
  h.cm._v = s3; h.dv.push(s2, s3);
  await sleep(0);

  h.tag.onclick(); // ouvrir ± → « tout » (cumulatif vs base)
  const nav = h.nav();
  ok("timeline : pill créée", !!nav && !!nav.count, String(nav));
  ok("timeline : défaut « tout · 3 »", nav.count.textContent === "tout · 3", nav.count.textContent);
  ok("timeline : « tout » = 3 modifications", /· 3 modifications/.test(h.notes[h.notes.length - 1]), h.notes[h.notes.length - 1]);

  // ‹ → 3/3 (intervention vivante : buffer réel, seule l'interv. 3 marquée)
  h.marksLog.length = 0;
  nav.prev.onclick();
  ok("timeline 3/3 : compteur", nav.count.textContent === "3 / 3", nav.count.textContent);
  ok("timeline 3/3 : buffer réel intact", h.cm._v === s3);
  ok("timeline 3/3 : une seule marque (multi-mots = UNE interv.)",
    h.marksLog.filter((m) => m.type === "add").length === 1
    && s3.slice(h.marksLog[0].from, h.marksLog[0].to).includes("de surface reduit"),
    JSON.stringify(h.marksLog));
  ok("timeline 3/3 : pas de voyage temporel", !h.dv.isBusy());

  // ‹ → 2/3 : voyage temporel — buffer = état APRÈS l'intervention 2
  h.marksLog.length = 0;
  nav.prev.onclick();
  ok("timeline 2/3 : compteur", nav.count.textContent === "2 / 3", nav.count.textContent);
  ok("timeline 2/3 : buffer d'époque (i2 sans i3)", h.cm._v === s2 && h.cm._v.includes("estivale") && !h.cm._v.includes("reduit"));
  ok("timeline 2/3 : isBusy (les hôtes suspendent le rechargement disque)", h.dv.isBusy());
  ok("timeline 2/3 : seule l'interv. 2 marquée",
    h.marksLog.filter((m) => m.type === "add").length === 1
    && s2.slice(h.marksLog[0].from, h.marksLog[0].to).includes("moyenne estivale"),
    JSON.stringify(h.marksLog));

  // ‹ → 1/3 puis › ×3 → retour à « tout », buffer réel restauré
  nav.prev.onclick();
  ok("timeline 1/3 : borne basse (‹ désactivé)", nav.prev.disabled === true, String(nav.prev.disabled));
  nav.next.onclick(); nav.next.onclick(); nav.next.onclick();
  ok("timeline retour « tout »", nav.count.textContent === "tout · 3", nav.count.textContent);
  ok("timeline retour : buffer réel restauré", h.cm._v === s3 && !h.dv.isBusy());

  // vue historique ouverte puis fermeture : restauration inconditionnelle
  nav.prev.onclick(); nav.prev.onclick(); // 2/3 (voyage temporel)
  ok("timeline re-2/3", h.dv.isBusy());
  h.tag.onclick(); // fermer la comparaison
  ok("timeline fermeture : buffer réel restauré", h.cm._v === s3 && !h.dv.isBusy());
  ok("timeline fermeture : comparaison fermée", !h.dv.isShown());

  // Rétablir depuis 2/3 cible exactement le texte affiché, quitte le voyage
  // temporel avant l'écriture et ajoute UNE intervention restore.
  h.tag.onclick();
  const restoreNav = h.nav();
  restoreNav.prev.onclick(); restoreNav.prev.onclick(); // 2 / 3
  await sleep(0); await sleep(0);
  const postsBeforeRestore = h.posts.length;
  await h.restore.onclick();
  await sleep(0); await sleep(0);
  ok("restore 2/3 : texte affiché exact", h.restored.at(-1) === s2, JSON.stringify(h.restored));
  ok("restore 2/3 : sortie voyage temporel", !h.dv.isBusy() && !h.dv.isShown());
  const restorePayload = h.posts.at(-1);
  const restoreOps = restorePayload?.ops || [];
  ok("restore 2/3 : une intervention restore", h.posts.length > postsBeforeRestore
    && restoreOps.filter((op: { type: string; intervention: { source: string; }; }) => op.type === "append" && op.intervention?.source === "restore").length === 1,
  JSON.stringify(restorePayload));

  // Un 409 du writer hôte ne peut ni journaliser ni écraser la vue réelle.
  {
    const failed = makeModuleHarness({ headText: base, restoreResult: false });
    failed.cm._v = s1; failed.dv.push(base, s1);
    failed.cm._v = s2; failed.dv.push(s1, s2);
    failed.tag.onclick(); failed.nav().prev.onclick(); failed.nav().prev.onclick();
    await sleep(0); await sleep(0);
    const count = failed.posts.length;
    await failed.restore.onclick();
    ok("restore 409 : aucune intervention", failed.posts.length === count, JSON.stringify(failed.posts));
    ok("restore 409 : buffer réel récupéré", failed.cm._v === s2 && !failed.dv.isBusy());
  }

  // Historique Git externe : Rétablir utilise le commit affiché, pas VERSIONS[idx].
  {
    const external = "contenu exact du commit externe\n";
    const hx = makeModuleHarness({ headText: base });
    hx.cm._v = s1; hx.dv.push(base, s1);
    hx.dv.compareExternal(external, "commit deadbee");
    await hx.restore.onclick();
    ok("restore commit externe : texte exact", hx.restored.at(-1) === external, JSON.stringify(hx.restored));
    const ops = hx.posts.at(-1)?.ops || [];
    ok("restore commit externe : intervention restore", ops.some((op: { type: string; intervention: { source: string; }; }) =>
      op.type === "append" && op.intervention?.source === "restore"), JSON.stringify(hx.posts.at(-1)));
  }
  {
    const hall = makeModuleHarness({headText: base});
    hall.cm._v = s1; hall.dv.push(base, s1);
    hall.tag.onclick();
    await hall.restore.onclick();
    ok("restore vue tout cible buffer courant exact", hall.restored.at(-1) === s1, JSON.stringify(hall.restored));
  }

  // interventions ANTÉRIEURES à la base (déjà committées) : exclues du compteur
  // — « tout · N » doit refléter exactement ce que le diff cumulé montre
  {
    const now = Date.now();
    // base = s2 (les interventions 1 et 2 sont DÉJÀ dans le commit-base) ;
    // le serveur rend deux vieilles versions d'avant la base
    const h3 = makeModuleHarness({
      headText: s2,
      headTs: Math.floor(now / 1000) - 60,
      server: journalOf(base, [step("i-1", base, s1, now - 300000), step("i-2", s1, s2, now - 200000)], s2),
    });
    h3.cm._v = s2; h3.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    // une seule intervention vivante depuis la base : i3
    h3.cm._v = s3;
    h3.dv.push(s2, s3);
    h3.tag.onclick();
    const nav3 = h3.nav();
    ok("timeline vs base : vieilles interventions committées exclues",
      nav3.count.textContent === "tout · 1", nav3.count.textContent);
    ok("timeline vs base : cumul = 1 modification (i3 seule)",
      /· 1 modification /.test(h3.notes[h3.notes.length - 1]), h3.notes[h3.notes.length - 1]);
    // …mais l'historique complet reste accessible : ‹ n'entre que sur i3
    nav3.prev.onclick();
    ok("timeline vs base : ‹ = 1/1 (la seule postérieure)", nav3.count.textContent === "1 / 1", nav3.count.textContent);
    ok("timeline vs base : borne (‹ éteint)", nav3.prev.disabled === true);
    h3.tag.onclick();
  }

  // un fichier aux fins de ligne Windows : l'éditeur n'a que des « \n »
  {
    const h = makeModuleHarness({ headText: "un\r\ndeux\r\ntrois\r\n" });
    h.cm._v = "un\ndeux\nquatre\n"; h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    ok("fins de ligne Windows : le texte de départ est comparable à l'éditeur",
      persistedState(h) && reopened(h).anchor?.text === "un\ndeux\ntrois\n", JSON.stringify(reopened(h).anchor?.text));
  }

  // une écriture externe pendant une vue historique : retour au présent propre
  const h2 = makeModuleHarness({ headText: base });
  await sleep(0); await sleep(0);
  h2.cm._v = s1; h2.dv.push(base, s1);
  h2.cm._v = s2; h2.dv.push(s1, s2);
  h2.tag.onclick();
  const nav2 = h2.nav();
  nav2.prev.onclick(); nav2.prev.onclick(); // 1/2 → voyage temporel
  ok("timeline h2 : en voyage", h2.dv.isBusy());
  // l'hôte recharge (agent) : setValue puis push — le module doit lâcher tt
  h2.cm._v = s3;
  h2.dv.push(s2, s3, { source: "external-reload", status: "applied" });
  ok("timeline écriture externe : sortie du voyage", !h2.dv.isBusy());
  ok("timeline écriture externe : buffer = disque (pas d'écrasement)", h2.cm._v === s3);
  // une sauvegarde pendant le voyage (compilation) : l'hôte enregistre le
  // document, pas la vieille version affichée, et rien n'a changé l'éditeur
  const h4 = makeModuleHarness({ headText: base });
  await sleep(0); await sleep(0);
  h4.cm._v = s1; h4.dv.push(base, s1);
  h4.cm._v = s2; h4.dv.push(s1, s2);
  h4.cm._v = s3; // retouche pas encore enregistrée
  h4.tag.onclick();
  const nav4 = h4.nav();
  nav4.prev.onclick(); nav4.prev.onclick();
  ok("timeline sauvegarde : une vieille version est affichée", h4.dv.isBusy() && h4.cm._v !== s3, h4.cm._v);
  ok("timeline sauvegarde : le document à enregistrer reste le vrai", h4.dv.documentText() === s3, h4.dv.documentText());
  h4.dv.push(s2, s3, { source: "user-save", status: "applied" });
  ok("timeline sauvegarde : le document revient à l'écran", !h4.dv.isBusy() && h4.cm._v === s3, h4.cm._v);

  // fichier NON SUIVI (pas de HEAD) : « tout » doit rester CUMULATIF (1ʳᵉ snapshot
  // → buffer), pas seulement le dernier delta — bug « je ne vois que Smith2020 »
  {
    const hU = makeModuleHarness({ headText: null }); // /githead → !ok
    await sleep(0); await sleep(0);
    hU.cm._v = s1; hU.dv.push(base, s1);
    hU.cm._v = s2; hU.dv.push(s1, s2);
    hU.cm._v = s3; hU.dv.push(s2, s3);
    hU.tag.onclick();
    const navU = hU.nav();
    ok("sans HEAD : pill « tout · 3 »", navU.count.textContent === "tout · 3", navU.count.textContent);
    // les 3 ajouts doivent tous être marqués (cumul), pas seulement le 3ᵉ
    const adds = hU.marksLog.filter((m) => m.type === "add");
    const joined = adds.map((m) => s3.slice(m.from, m.to)).join(" | ");
    ok("sans HEAD : « tout » marque l'interv. 1 (neige)", joined.includes("fraiche") || joined.includes("poudreuse"), joined);
    ok("sans HEAD : « tout » marque l'interv. 2 (température)", joined.includes("estivale") || joined.includes("moyenne"), joined);
    ok("sans HEAD : « tout » marque l'interv. 3 (albedo)", joined.includes("reduit") || joined.includes("surface"), joined);
    ok("sans HEAD : au moins 3 marques d'ajout (cumul)", adds.length >= 3, JSON.stringify(adds));
    hU.tag.onclick();
  }
}

// ------------------------------------------- marques SOURCE pour la Lecture
// Améliorations 2026-08-22 : kind « bridge » pour les fragments inchangés
// absorbés par la fusion sémantique, texte de suppression NON tronqué dans les
// marques publiées, et relais onNavigate (⌥↓/⌥↑ suivis par la vue Lecture).
async function readingMarksTests() {
  const before = "aa bb cc dd ee\n";
  const after = "aa XX cc YY ee\n";
  // R1. chemin cm5 (applyRender) : le pont « cc » est publié à part, en bridge
  {
    const published = [];
    const h = makeModuleHarness({ onMarks: (list) => published.push(list) });
    h.cm._v = after;
    h.dv.push(before, after);
    h.tag.onclick();
    await sleep(50);
    const last = published.at(-1) || [];
    const kinds = last.map((m: { kind: string; text: string; }) => m.kind + ":" + m.text.trim());
    ok("bridge cm5 : ajout XX publié", kinds.some((k: string) => k === "add:XX"), JSON.stringify(last));
    ok("bridge cm5 : ajout YY publié", kinds.some((k: string) => k === "add:YY"), JSON.stringify(last));
    ok("bridge cm5 : pont cc en kind bridge", kinds.some((k: string) => k === "bridge:cc"), JSON.stringify(last));
    ok("bridge cm5 : cc jamais en add", !kinds.some((k: string) => k === "add:cc" || /^add:XX cc/.test(k)), JSON.stringify(last));
    h.tag.onclick();
  }
  // R2. chemin cm6 (computeSrcMarks) : même contrat que le chemin cm5
  {
    const published = [];
    const h = makeModuleHarness({ onMarks: (list) => published.push(list) });
    h.cm.hasNativeMergeDiff = true;
    h.cm.showMergeDiff = () => [];
    h.cm._v = after;
    h.dv.push(before, after);
    h.tag.onclick();
    await sleep(50);
    const last = published.at(-1) || [];
    const kinds = last.map((m: { kind: string; text: string; }) => m.kind + ":" + m.text.trim());
    ok("bridge cm6 : ajouts XX et YY publiés", kinds.some((k: string) => k === "add:XX") && kinds.some((k: string) => k === "add:YY"), JSON.stringify(last));
    ok("bridge cm6 : pont cc en kind bridge", kinds.some((k: string) => k === "bridge:cc"), JSON.stringify(last));
    h.tag.onclick();
  }
  // R3. suppression longue : le texte publié pour la Lecture n'est PAS tronqué
  {
    const cutText = ("glacier albedo declines sharply after each fire season and ").repeat(4).trim(); // > 160 car.
    const longBefore = "debut " + cutText + " fin\n";
    const longAfter = "debut fin\n";
    const published = [];
    const h = makeModuleHarness({ onMarks: (list) => published.push(list) });
    h.cm.hasNativeMergeDiff = true; // chemin cm6 : c'est computeSrcMarks qui tronquait
    h.cm.showMergeDiff = () => [];
    h.cm._v = longAfter;
    h.dv.push(longBefore, longAfter);
    h.tag.onclick();
    await sleep(50);
    const del = (published.at(-1) || []).find((m: { kind: string; }) => m.kind === "del");
    ok("del non tronqué : marque publiée", !!del, JSON.stringify(published.at(-1)));
    ok("del non tronqué : texte complet (> 160 car., sans ⋯)",
      del && del.text.length > 160 && !del.text.includes("⋯"), del && del.text.length + " car.");
    // la marque porte sa PLACE dans le texte d'aujourd'hui : la Lecture y déplie
    // le barré, dans la phrase, pas en tête de bloc
    ok("del : place publiée", del && longAfter.slice(del.at).startsWith("fin"), del && JSON.stringify(del.at));
    h.tag.onclick();
  }
  // R3b. remplacement : la place d'une suppression est celle du texte AJOUTÉ qui
  // la remplace — les deux chemins cm5 et cm6 publient le même contrat, avec le
  // texte pour lequel les marques sont faites
  for (const native of [false, true]) {
    const published = [], texts = [];
    const h = makeModuleHarness({ onMarks: (list, text) => { published.push(list); texts.push(text); } });
    if (native) { h.cm.hasNativeMergeDiff = true; h.cm.showMergeDiff = () => []; }
    const b2 = "intro formally RAQDPS-FW with emissions considered here\n";
    const a2 = "intro officially designated RAQDPS-FW with emissions considered here\n";
    h.cm._v = a2;
    h.dv.push(b2, a2);
    h.tag.onclick();
    await sleep(50);
    const marks = published.at(-1) || [], del2 = marks.find((m: { kind: string; }) => m.kind === "del");
    ok(`del remplacement (${native ? "cm6" : "cm5"}) : à la place du texte de remplacement`,
      del2 && a2.slice(del2.at).startsWith("officially"), del2 && JSON.stringify(del2));
    ok(`marques (${native ? "cm6" : "cm5"}) : chacune à sa place, dans le texte publié avec elles`,
      texts.at(-1) === a2 && marks.every((m: { kind: string; at: number; text: string; }) => m.kind === "del" || a2.startsWith(m.text, m.at)), JSON.stringify(marks));
    h.tag.onclick();
  }
  // R3c. l'agent écrit encore, comparaison ouverte : les marques laissent la
  // place aux suivantes, sans un instant sans marque (elles clignotaient)
  for (const native of [false, true]) {
    const published: Array<{count: number; text: string}> = [];
    const h = makeModuleHarness({ onMarks: (list, text) => published.push({count: list.length, text}) });
    if (native) { h.cm.hasNativeMergeDiff = true; h.cm.showMergeDiff = () => []; }
    h.cm._v = "un DEUX trois\n";
    h.dv.push("un deux trois\n", h.cm._v);
    h.tag.onclick();
    await sleep(50);
    const opened = published.length;
    h.cm._v = "un DEUX TROIS\n";
    h.dv.push("un DEUX trois\n", h.cm._v);
    await sleep(50);
    ok(`marques (${native ? "cm6" : "cm5"}) : pas de clignotement quand l'agent écrit encore`,
      published.length > opened && published.slice(opened).every(({count}) => count > 0) && published.at(-1).text === h.cm._v, JSON.stringify(published));
    h.tag.onclick();
    ok(`marques (${native ? "cm6" : "cm5"}) : retirées en fermant`, published.at(-1).count === 0, JSON.stringify(published.at(-1)));
  }
  // R4. onNavigate : l'hôte peut router ⌥↓/⌥↑ vers la Lecture (retour true =
  // pas de défilement éditeur)
  {
    const navCalls = [];
    const h = makeModuleHarness({ onNavigate: (line, index, total) => { navCalls.push({line, index, total}); return true; } });
    h.cm._v = after;
    h.dv.push(before, after);
    h.tag.onclick();
    await sleep(50);
    ok("onNavigate : appelé à l'ouverture de la comparaison", navCalls.length >= 1, JSON.stringify(navCalls));
    ok("onNavigate : index/total cohérents", navCalls.every((c) => c.total >= 1 && c.index >= 0 && c.index < c.total), JSON.stringify(navCalls));
    ok("onNavigate true : l'éditeur ne défile pas", h.scrollLog.length === 0, JSON.stringify(h.scrollLog));
    h.tag.onclick();
  }
}

// --------------------------------- F2. revue ancrée (variante F2, 2026-09-10)
// render() appelle cm.showMergeDiff(v.before, {onDecision, individual: true,
// anchored: true, onLatest}) — plus de `toolbar`, plus de #dvReview flottant :
// la pilule inline + le trait en rangées visuelles vivent DANS CodeMirror
// (donc hors de portée de ce faux cm). Ce qui reste testable côté module :
// - les options passées à showMergeDiff (anchored/individual/onLatest/onDecision) ;
// - cm.focusPassage(rang) à l'ouverture et à la navigation (gotoChange) ;
// - le clavier ⌥↩/⌥⌫ (document) → decideCurrent() → cm.decidePassage() ;
// - le toast d'annulation (#diffUndo, .dv-undo-toast), monté paresseusement
//   par showUndo() dans undoToastHost() (cm.getWrapperElement().closest("#left")
//   ou son parentElement), jamais dans la barre (els.group).
function fakeReviewHost() {
  const host: Record<string,any> = { _children: [], classList: { add(..._args) {}, remove(..._args) {}, toggle(..._args) {}, contains: () => false } };
  host.appendChild = (n) => { host._children.push(n); return n; };
  return host;
}
async function individualReviewCardTests() {
  const before = "aa bb cc\n", after = "aa XX cc\n";
  const onePoint = () => [{ pos: { line: 0, ch: 0 }, ch: 0 }];

  // 1. showMergeDiff reçoit anchored: true (ni gouttière, ni carte flottante)
  {
    const h = makeModuleHarness({ individualReview: true });
    const host = fakeReviewHost();
    h.cm.getWrapperElement = () => ({ parentElement: host }); // pas de .closest → repli parentElement
    h.cm.hasNativeMergeDiff = true;
    let capturedOpts = null;
    h.cm.showMergeDiff = (b, opts) => { capturedOpts = opts; return onePoint(); };
    h.cm._v = after;
    h.dv.push(before, after);
    h.tag.onclick(); // ouvre la revue de la dernière intervention
    ok("revue individuelle : showMergeDiff reçoit anchored: true et onLatest (ni gouttière, ni carte)",
      !!capturedOpts && capturedOpts.anchored === true && capturedOpts.individual === true
        && typeof capturedOpts.onLatest === "function" && capturedOpts.toolbar === undefined,
      JSON.stringify(capturedOpts));
    ok("revue individuelle : aucune carte #dvReview montée (F2 est ancrée dans CodeMirror)",
      !host._children.some((c) => c && c.id === "dvReview"), JSON.stringify(host._children.map((c) => c && c.id)));
    h.tag.onclick(); // toggle(false) : referme la revue
  }

  // 2. Ouvrir un passage désigne le changement courant via cm.focusPassage
  {
    const h = makeModuleHarness({ individualReview: true });
    h.cm.hasNativeMergeDiff = true;
    h.cm.showMergeDiff = onePoint;
    const focus: number[] = [];
    h.cm.focusPassage = (at) => focus.push(at);
    h.cm._v = after;
    h.dv.push(before, after);
    h.tag.onclick(); // gotoChange(0, true) au premier rendu du passage
    ok("revue individuelle : ouvrir un passage désigne le changement courant (focusPassage)",
      focus.includes(0), JSON.stringify(focus));
    h.tag.onclick();
  }

  // 3. ⌥↩ (document, altKey+code Enter) garde le passage courant via decidePassage
  // et range la décision au journal
  {
    const h = makeModuleHarness({ individualReview: true });
    h.cm.hasNativeMergeDiff = true;
    h.cm.showMergeDiff = onePoint;
    h.cm._v = after;
    h.dv.push(before, after);
    await sleep(50); // laisse /versions journaliser l'intervention (id auto-généré)
    h.tag.onclick();
    const it = persistedInterventions(h)[0];
    ok("revue individuelle : intervention journalisée avant décision", !!it && it.after === after, JSON.stringify(it));
    const calls = [];
    h.cm.decidePassage = (kind, at) => {
      calls.push([kind, at]);
      return { kind, current: h.cm.getValue(), text: h.cm.getValue(), base: "<base ajustée>" };
    };
    h.fireKeydown({ altKey: true, metaKey: false, ctrlKey: false, code: "Enter", key: "Enter" });
    await sleep(50);
    ok("revue individuelle : ⌥↩ garde le passage courant via decidePassage(\"accept\", rang)",
      calls.length === 1 && calls[0][0] === "accept" && calls[0][1] === 0, JSON.stringify(calls));
    const saved = persistedReview(h);
    ok("revue individuelle : ⌥↩ enregistre la base ajustée au journal",
      !!it && saved[it.id] && saved[it.id].base === "<base ajustée>", JSON.stringify(saved));
    h.tag.onclick();
  }

  // 4. ⌥⌫ (keydown global document, hors focus texte) ignore le bloc courant
  {
    const h = makeModuleHarness({ individualReview: true });
    h.cm.hasNativeMergeDiff = true;
    h.cm.showMergeDiff = onePoint;
    h.cm._v = after;
    h.dv.push(before, after);
    await sleep(50);
    h.tag.onclick();
    h.cm.decidePassage = (kind, at) => ({ kind, current: h.cm.getValue(), text: before, base: before });
    h.fireKeydown({ altKey: true, metaKey: false, ctrlKey: false, code: "Backspace", key: "Backspace" });
    await sleep(50);
    ok("revue individuelle : ⌥⌫ (document, altKey+code Backspace) ignore le bloc courant et restaure le texte du refus",
      h.restored.at(-1) === before, JSON.stringify(h.restored));
    h.tag.onclick();
  }

  // 5. Le toast d'annulation est monté paresseusement dans le volet éditeur
  // (jamais dans la barre) au premier décision, puis s'efface à la fermeture.
  {
    const h = makeModuleHarness({ individualReview: true });
    const host = fakeReviewHost();
    h.cm.getWrapperElement = () => ({ parentElement: host });
    h.cm.hasNativeMergeDiff = true;
    h.cm.showMergeDiff = onePoint;
    h.cm._v = after;
    h.dv.push(before, after);
    await sleep(50);
    h.tag.onclick();
    ok("revue individuelle : aucun toast d'annulation avant décision",
      !host._children.some((c) => c && c.id === "diffUndo"), JSON.stringify(host._children.map((c) => c && c.id)));
    h.cm.decidePassage = (kind) => ({ kind, current: h.cm.getValue(), text: h.cm.getValue(), base: "<base ajustée>" });
    h.fireKeydown({ altKey: true, metaKey: false, ctrlKey: false, code: "Enter", key: "Enter" });
    await sleep(50);
    const undo = host._children.find((c) => c && c.id === "diffUndo");
    ok("revue individuelle : le toast d'annulation est monté dans le volet éditeur après une décision",
      !!undo && undo.className === "dv-undo-toast" && undo.hidden === false,
      JSON.stringify({found: !!undo, className: undo && undo.className, hidden: undo && undo.hidden}));
    ok("revue individuelle : le toast n'est pas ajouté à la barre",
      !h.group._children.some((c) => c && c.id === "diffUndo"), JSON.stringify(h.group._children.map((c) => c && c.id)));
    h.tag.onclick(); // fermeture de la revue (toggle(false) → hideUndo())
    ok("revue individuelle : fermer la revue cache le toast d'annulation", undo.hidden === true, String(undo.hidden));
  }

  // 6. Retouches de l'auteur après l'intervention : le Diff s'ouvre QUAND MÊME
  // sur le texte vivant (refuser laissait la comparaison muette — Thierry
  // 2026-09-10, « Sauvegarde tes retouches » sur methods_en.tex 29/29) et le
  // passage reste décidable (onDecision est fourni, pas null).
  {
    const h = makeModuleHarness({ individualReview: true });
    h.cm.hasNativeMergeDiff = true;
    let comparedBefore = null, capturedOpts = null;
    h.cm.showMergeDiff = (b, opts) => { comparedBefore = b; capturedOpts = opts; return onePoint(); };
    h.cm._v = after;
    h.dv.push(before, after);
    // L'auteur retouche le paragraphe après le passage de l'agent.
    const edited = "aa XX cc retouché par l'auteur\n";
    h.cm._v = edited;
    h.notes.length = 0;
    h.tag.onclick();
    ok("revue individuelle : une retouche postérieure n'empêche plus d'ouvrir le Diff",
      h.dv.isShown() === true, JSON.stringify(h.notes));
    ok("revue individuelle : aucune invite « Sauvegarde tes retouches »",
      !h.notes.some((note) => /Sauvegarde tes/.test(note)), JSON.stringify(h.notes));
    ok("revue individuelle : la comparaison part de l'état d'avant l'intervention",
      comparedBefore === before, JSON.stringify(comparedBefore));
    ok("revue individuelle : le buffer vivant n'est pas remplacé par un état historique",
      h.cm.getValue() === edited, JSON.stringify(h.cm.getValue()));
    ok("revue individuelle : le passage reste décidable (onDecision fourni, pas null)",
      !!capturedOpts && typeof capturedOpts.onDecision === "function", JSON.stringify(capturedOpts && typeof capturedOpts.onDecision));
  }
}

// ---------------------------------------- décisions de revue durables (2026-09-11)
// Le localStorage du WebView ne survit pas au redémarrage (PIEGES_CONNUS §1) :
// les décisions « Garder »/« Ignorer »/« Tout accepter » se journalisent via
// l'op `review` de /versions, et se reconstruisent depuis le serveur.
async function durableReviewTests() {
  const before = "aa bb cc\n", after = "aa XX cc\n";
  const onePoint = () => [{ pos: { line: 0, ch: 0 }, ch: 0 }];
  const reviewOps = (h) => h.posts.flatMap((post) => post.ops || []).filter((op: { type: string; }) => op.type === "review");

  // 1. Une décision poste une op `review` avec les empreintes de la base
  // ajustée et du texte résultant (et leurs textes).
  {
    const h = makeModuleHarness({ individualReview: true });
    h.cm.hasNativeMergeDiff = true;
    h.cm.showMergeDiff = onePoint;
    h.cm._v = after;
    h.dv.push(before, after);
    await sleep(50);
    h.tag.onclick();
    const it = persistedInterventions(h)[0];
    const adjusted = "aa bb cc ajusté\n";
    h.cm.decidePassage = (kind) => ({ kind, current: h.cm.getValue(), text: h.cm.getValue(), base: adjusted });
    h.fireKeydown({ altKey: true, metaKey: false, ctrlKey: false, code: "Enter", key: "Enter" });
    await sleep(50);
    const ops = reviewOps(h);
    ok("revue durable : la décision poste une op review avec les bons hashes",
      ops.length === 1 && ops[0].id === it.id && ops[0].review?.baseHash === sha256(adjusted)
        && ops[0].review?.textHash === sha256(after) && ops[0].review.accepted === undefined
        && ops[0].texts?.[sha256(adjusted)] === adjusted && !(sha256(after) in ops[0].texts),
      JSON.stringify(ops));
    // Une même décision acquittée ne repart pas ; une nouvelle repart.
    h.cm.decidePassage = (kind) => ({ kind, current: h.cm.getValue(), text: h.cm.getValue(), base: adjusted });
    h.fireKeydown({ altKey: true, metaKey: false, ctrlKey: false, code: "Enter", key: "Enter" });
    await sleep(50);
    ok("revue durable : une décision identique acquittée ne repart pas", reviewOps(h).length === 1,
      JSON.stringify(reviewOps(h)));
    const adjusted2 = "aa bb cc ajusté deux\n";
    h.cm.decidePassage = (kind) => ({ kind, current: h.cm.getValue(), text: h.cm.getValue(), base: adjusted2 });
    h.fireKeydown({ altKey: true, metaKey: false, ctrlKey: false, code: "Enter", key: "Enter" });
    await sleep(50);
    ok("revue durable : une décision différente repart", reviewOps(h).length === 2
      && reviewOps(h)[1].review.baseHash === sha256(adjusted2), JSON.stringify(reviewOps(h)));
    ok("revue durable : une page rouverte retrouve la dernière décision",
      persistedReview(h)[it.id]?.base === adjusted2, JSON.stringify(persistedReview(h)));
    h.tag.onclick();
  }

  // 2. « Tout accepter » journalise accepted:true pour chaque intervention.
  {
    const h = makeModuleHarness({ individualReview: true });
    h.cm.hasNativeMergeDiff = true;
    h.cm.showMergeDiff = onePoint;
    h.cm._v = after;
    h.dv.push(before, after);
    await sleep(50);
    const it = persistedInterventions(h)[0];
    const acceptAll = h.group._children.find((c) => c && c.id === "diffAcceptAll");
    ok("revue durable : bouton Tout accepter présent", !!acceptAll);
    acceptAll.onclick();
    await sleep(50);
    const ops = reviewOps(h);
    ok("revue durable : Tout accepter poste review accepted:true",
      ops.length === 1 && ops[0].id === it.id && ops[0].review?.accepted === true
        && ops[0].review.baseHash === sha256(after) && ops[0].review.textHash === sha256(after),
      JSON.stringify(ops));
    ok("revue durable : Tout accepter ne renvoie pas les textes déjà journalisés",
      Object.keys(ops[0].texts || {}).length === 0, JSON.stringify(Object.keys(ops[0].texts || {})));
  }

  // 2b. « Tout accepter » sur un long historique chargé du serveur : 189 ops
  // review sans un seul texte (chaque texte y est déjà, par l'append). Avec
  // les textes, 189 × 17 Ko = 3,2 Mo → 413 côté Rust (Thierry 2026-09-11).
  {
    const n = 189, filler = "x".repeat(17 * 1024);
    const entries = []; let prev = "base longue\n";
    for (let i = 1; i <= n; i++) {
      const next = `version ${i} ${filler}\n`;
      entries.push(step(`i-${String(i).padStart(3, "0")}`, prev, next, i, "external-reload"));
      prev = next;
    }
    const h = makeModuleHarness({ individualReview: true, headText: null,
      server: journalOf("base longue\n", entries, prev, { revision: 7 }) });
    h.cm.hasNativeMergeDiff = true;
    h.cm.showMergeDiff = onePoint;
    h.cm._v = prev; h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    ok("revue durable : 189 interventions chargées (compteur 189/189)", h.nav()?.count.textContent === `${n}/${n}`,
      JSON.stringify({ count: h.nav()?.count.textContent, notes: h.notes }));
    const acceptAll = h.group._children.find((c) => c && c.id === "diffAcceptAll");
    acceptAll.onclick();
    await sleep(50);
    const ops = reviewOps(h);
    const bytes = Buffer.byteLength(JSON.stringify(h.posts[h.posts.length - 1] || {}));
    ok("revue durable : Tout accepter sur 189 interventions = 189 ops review, aucun texte, corps < 200 Ko",
      ops.length === n && ops.every((op) => op.review?.accepted === true && Object.keys(op.texts || {}).length === 0)
        && bytes < 200 * 1024,
      JSON.stringify({ ops: ops.length, bytes, texts: ops.slice(0, 3).map((op) => Object.keys(op.texts || {}).length) }));
    ok("revue durable : après Tout accepter, l'historique est vide",
      h.nav()?.count.textContent === "0" || h.nav()?.count.textContent === "0/0",
      JSON.stringify(h.nav()?.count.textContent));
  }

  // 3. Rechargement depuis un état serveur qui porte `review` (localStorage
  // vide au redémarrage) : l'intervention acceptée est absente de l'historique
  // ‹ n/N ›.
  {
    const base = "base durable\n", mid = "milieu durable\n", last = "fin durable\n";
    const h = makeModuleHarness({ individualReview: true, headText: null,
      server: journalOf(base, [step("i-1", base, mid, 1), step("i-2", mid, last, 2)], last,
        { revision: 2, review: { "i-2": { base: last, text: last, accepted: true } } }) });
    h.cm.hasNativeMergeDiff = true;
    h.cm.showMergeDiff = onePoint;
    h.cm._v = last; h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    const count = h.nav()?.count.textContent;
    ok("revue durable : l'intervention acceptée côté serveur quitte l'historique (compteur 1/1)",
      count === "1/1", JSON.stringify({ count, notes: h.notes }));
    const saved = persistedReview(h);
    ok("revue durable : la décision du serveur est intacte",
      saved["i-2"]?.accepted === true && saved["i-2"].base === last && saved["i-2"].text === last, JSON.stringify(saved));
    ok("revue durable : rien à re-poster après reconstruction (décision acquittée)",
      reviewOps(h).length === 0, JSON.stringify(h.posts));
  }

  // 3b. Une décision PARTIELLE journalisée survit au redémarrage : la revue
  // repart de la base ajustée, pas du `before` de l'intervention (symptôme 3).
  {
    const base = "base partielle\n", last = "fin partielle\n", adjusted = "base partielle ajustée\n";
    const h = makeModuleHarness({ individualReview: true, headText: null,
      server: journalOf(base, [step("i-1", base, last, 1)], last, { revision: 1, review: { "i-1": { base: adjusted, text: last } } }) });
    h.cm.hasNativeMergeDiff = true;
    const compared: string[] = [];
    h.cm.showMergeDiff = (b) => { compared.push(b); return onePoint(); };
    h.cm._v = last; h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    ok("revue durable : une décision partielle ne retire pas l'intervention (1/1)", h.nav()?.count.textContent === "1/1",
      h.nav()?.count.textContent);
    h.tag.onclick();
    ok("revue durable : la revue repart de la base ajustée journalisée", compared.at(-1) === adjusted, JSON.stringify(compared));
    h.tag.onclick();
  }

  // 3c. Annuler une décision poste `review: null` (le serveur la retire).
  {
    const before = "aa bb cc\n", after = "aa XX cc\n";
    const h = makeModuleHarness({ individualReview: true });
    const host = fakeReviewHost();
    h.cm.getWrapperElement = () => ({ parentElement: host });
    h.cm.hasNativeMergeDiff = true;
    h.cm.showMergeDiff = onePoint;
    h.cm._v = after; h.dv.push(before, after);
    await sleep(50);
    h.tag.onclick();
    const it = persistedInterventions(h)[0];
    h.cm.decidePassage = (kind) => ({ kind, current: h.cm.getValue(), text: h.cm.getValue(), base: "aa bb cc ajusté\n" });
    h.fireKeydown({ altKey: true, metaKey: false, ctrlKey: false, code: "Enter", key: "Enter" });
    await sleep(50);
    ok("revue durable (annulation) : décision acquittée d'abord", reviewOps(h).length === 1 && reviewOps(h)[0].review !== null);
    const undo = host._children.find((c) => c && c.id === "diffUndo");
    await undo.onclick();
    await sleep(50);
    const ops = reviewOps(h);
    ok("revue durable (annulation) : l'annulation poste review:null pour l'id",
      ops.length === 2 && ops[1].id === it.id && ops[1].review === null, JSON.stringify(ops));
    ok("revue durable (annulation) : une page rouverte n'a plus la décision", !persistedReview(h)[it.id], JSON.stringify(persistedReview(h)));
    h.tag.onclick();
  }

  // 3d. Conflit de révision (409) : les décisions du serveur sont adoptées et
  // acquittées ; la décision locale non acquittée repart à la reprise.
  {
    const base = "base conflit\n", mid = "milieu conflit\n", last = "fin conflit\n";
    const h = makeModuleHarness({ individualReview: true, headText: null,
      server: journalOf(base, [step("i-1", base, mid, 1), step("i-2", mid, last, 2)], last, { revision: 4 }),
      onPost: ({server, count}) => { if (count === 1) otherView(server, (journal) => journal.accept(journal.steps[0])); } });
    h.cm.hasNativeMergeDiff = true;
    h.cm.showMergeDiff = onePoint;
    h.cm._v = last; h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    h.tag.onclick();
    const adjusted = "milieu conflit ajusté\n";
    h.cm.decidePassage = (kind) => ({ kind, current: h.cm.getValue(), text: h.cm.getValue(), base: adjusted });
    h.fireKeydown({ altKey: true, metaKey: false, ctrlKey: false, code: "Enter", key: "Enter" });
    await sleep(50);
    const ops = reviewOps(h);
    const retry = h.posts.at(-1);
    ok("revue durable (409) : la reprise ne renvoie que la décision locale, à la révision serveur",
      h.posts.length === 2 && retry.expectedRevision === 5
        && ops.filter((op: { id: string; }) => op.id === "i-2").length === 2 && !ops.some((op: { id: string; }) => op.id === "i-1"),
      JSON.stringify(h.posts.map((post) => ({ rev: post.expectedRevision, ops: post.ops.map((op) => op.type + ":" + (op.id || "")) }))));
    const saved = persistedReview(h);
    ok("revue durable (409) : la décision du serveur est adoptée (i-1 accepté), la locale conservée",
      saved["i-1"]?.accepted === true && saved["i-2"]?.base === adjusted, JSON.stringify(saved));
    h.tag.onclick();
  }

  // 4. Une décision que le serveur n'a jamais reçue revient du brouillon et
  // repart au rechargement ; celles du serveur restent.
  {
    const base = "base repli\n", mid = "milieu repli\n", last = "fin repli\n";
    const server = journalOf(base, [step("i-1", base, mid, 1), step("i-2", mid, last, 2)], last,
      { revision: 2, review: { "i-2": { base: last, text: last, accepted: true } } });
    const localAdjusted = "base ajustée locale\n";
    const h = makeModuleHarness({ individualReview: true, headText: null, server,
      draft: draftOf(server, (journal) => journal.decide("i-1", { base: localAdjusted, text: mid })) });
    h.cm.hasNativeMergeDiff = true;
    h.cm.showMergeDiff = onePoint;
    h.cm._v = last; h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    const saved = persistedReview(h);
    ok("revue durable : la décision du serveur reste (i-2 accepté)",
      saved["i-2"]?.accepted === true && saved["i-2"].base === last, JSON.stringify(saved));
    ok("revue durable : la décision du brouillon est gardée (i-1)",
      saved["i-1"]?.base === localAdjusted, JSON.stringify(saved));
    const ops = reviewOps(h);
    ok("revue durable : seule la décision locale non acquittée est rejouée",
      ops.length === 1 && ops[0].id === "i-1" && ops[0].review?.baseHash === sha256(localAdjusted)
        && ops[0].texts?.[sha256(localAdjusted)] === localAdjusted, JSON.stringify(h.posts));
  }

  // Le même document ouvert deux fois : ce que l'auteur enregistre dans une
  // vue n'est pas une proposition d'agent dans l'autre.
  for (const [what, source, shown] of [
    ["enregistrée par l'auteur", "user-save", false], ["écrite par l'agent", "external-reload", true],
  ] as const) {
    const base = "avant deux vues\n", after = "apres deux vues\n";
    const h = makeModuleHarness({ individualReview: true, headText: null, server: journalOf(base, [], base) });
    h.cm.hasNativeMergeDiff = true;
    h.cm.showMergeDiff = onePoint;
    h.cm._v = base; h.ctx.__tick();
    await sleep(0); await sleep(0); await sleep(0);
    // L'autre vue a déjà raconté l'écriture quand celle-ci la voit sur le disque.
    const other = newJournal();
    other.absorb(h.server.state());
    saveStep(other, step("autre-vue", base, after, Date.now(), source));
    const batch = other.batch()!;
    h.server.post(JSON.parse(JSON.stringify({ expectedRevision: other.revision, ops: batch.ops })));
    h.cm._v = after;
    h.dv.push(base, after, { source: "external-reload", status: "applied" });
    await sleep(0); await sleep(0); await sleep(0);
    ok(`deux vues : une écriture ${what} n'est racontée qu'une fois`,
      persistedInterventions(h).length === 1 && h.server.steps[0]?.id === "autre-vue", JSON.stringify(h.server.steps));
    ok(`deux vues : la revue ${shown ? "reste ouverte" : "se referme"} quand elle est ${what}`,
      h.dv.isShown() === shown && h.cm._v === after, JSON.stringify({ shown: h.dv.isShown(), notes: h.notes }));
  }
}

// --------------------------- une intervention entièrement décidée quitte l'historique
// Symptôme (Thierry 2026-09-11) : après avoir accepté tous les passages d'une
// intervention, elle restait dans ‹ n/N › et ses diffs restaient visibles —
// seul « Tout accepter » posait `accepted`.
async function reviewCompletionTests() {
  const onePoint = () => [{ pos: { line: 0, ch: 0 }, ch: 0 }];
  const reviewOps = (h) => h.posts.flatMap((post) => post.ops || []).filter((op: { type: string; }) => op.type === "review");
  const decide = (h, kind: string, base: string) => {
    h.cm.decidePassage = (k) => ({ kind: k, current: h.cm.getValue(), text: h.cm.getValue(), base });
    h.fireKeydown({ altKey: true, metaKey: false, ctrlKey: false,
      code: kind === "accept" ? "Enter" : "Backspace", key: kind === "accept" ? "Enter" : "Backspace" });
  };

  // 1. Deux interventions : la dernière décision de la 2ᵉ la retire, le
  // compteur passe de 2/2 à 1/1 et la revue reste ouverte sur la 1ʳᵉ.
  {
    const base = "aa bb cc\n", mid = "aa XX cc\n", last = "aa XX cc dd\n";
    const h = makeModuleHarness({ individualReview: true });
    const host = fakeReviewHost();
    h.cm.getWrapperElement = () => ({ parentElement: host });
    h.cm.hasNativeMergeDiff = true;
    const compared: string[] = [];
    h.cm.showMergeDiff = (b) => { compared.push(b); return onePoint(); };
    h.cm._v = mid; h.dv.push(base, mid);
    h.cm._v = last; h.dv.push(mid, last);
    await sleep(50);
    h.tag.onclick();
    ok("intervention décidée : revue ouverte sur 2/2", h.nav()?.count.textContent === "2/2", h.nav()?.count.textContent);
    const ids = persistedInterventions(h).map((it) => it.id);
    // Décision partielle : base ajustée ≠ texte vivant → l'intervention reste.
    decide(h, "accept", "aa XX cc\n");
    await sleep(50);
    ok("intervention décidée : une décision partielle ne la retire pas", h.nav()?.count.textContent === "2/2",
      h.nav()?.count.textContent);
    // Dernière décision : la base ajustée rejoint le texte vivant → plus aucun bloc.
    decide(h, "accept", last);
    await sleep(50);
    ok("intervention décidée : la dernière décision la retire de l'historique (compteur 1/1)",
      h.nav()?.count.textContent === "1/1", JSON.stringify({ count: h.nav()?.count.textContent, notes: h.notes }));
    // Fixture d'une seule ligne : le delta accepté chevauche la modification
    // de la 1ʳᵉ intervention → pas de transplantation, base inchangée (repli).
    ok("intervention décidée : la revue reste ouverte sur l'intervention précédente (repli : base inchangée)",
      h.dv.isShown() === true && compared.at(-1) === base, JSON.stringify(compared));
    const saved = persistedReview(h);
    ok("intervention décidée : le journal porte accepted:true", saved[ids[1]]?.accepted === true, JSON.stringify(saved));
    const last2 = reviewOps(h).filter((op) => op.id === ids[1]).at(-1);
    ok("intervention décidée : l'op review journalise accepted:true",
      !!last2 && last2.review?.accepted === true && last2.review.baseHash === sha256(last), JSON.stringify(reviewOps(h)));
    const undo = host._children.find((c) => c && c.id === "diffUndo");
    ok("intervention décidée : la décision qui clôt reste annulable (toast offert après la navigation automatique)",
      !!undo && undo.hidden === false, String(undo && undo.hidden));
    h.tag.onclick();
  }

  // 1b. Fixture multi-paragraphes : le delta accepté de la 2ᵉ intervention est
  // transplanté dans la base de la 1ʳᵉ — ses blocs déjà acceptés n'y
  // réapparaissent pas ; la transplantation est journalisée et annulable.
  {
    const base = "p1\n\np2\n\np3\n", mid = "P1\n\np2\n\np3\n", last = "P1\n\np2\n\nP3\n";
    const seeded = "p1\n\np2\n\nP3\n";
    const h = makeModuleHarness({ individualReview: true });
    const host = fakeReviewHost();
    h.cm.getWrapperElement = () => ({ parentElement: host });
    h.cm.hasNativeMergeDiff = true;
    const compared: string[] = [];
    h.cm.showMergeDiff = (b) => { compared.push(b); return onePoint(); };
    h.cm._v = mid; h.dv.push(base, mid);
    h.cm._v = last; h.dv.push(mid, last);
    await sleep(50);
    h.tag.onclick();
    const ids = persistedInterventions(h).map((it) => it.id);
    decide(h, "accept", last);
    await sleep(50);
    ok("transplantation : compteur 1/1 après la clôture de la 2ᵉ", h.nav()?.count.textContent === "1/1", h.nav()?.count.textContent);
    ok("transplantation : la 1ʳᵉ se compare à sa base + delta accepté (P3 n'est plus un bloc)",
      compared.at(-1) === seeded, JSON.stringify(compared));
    const saved = persistedReview(h);
    ok("transplantation : base transplantée au journal sans accepted",
      saved[ids[0]]?.base === seeded && saved[ids[0]].accepted === undefined && saved[ids[1]]?.accepted === true, JSON.stringify(saved));
    const opsPrev = reviewOps(h).filter((op) => op.id === ids[0]);
    ok("transplantation : journalisée par une op review", opsPrev.length === 1 && opsPrev[0].review?.baseHash === sha256(seeded),
      JSON.stringify(reviewOps(h)));
    // Annuler la décision qui a clos la 2ᵉ : elle revient, la transplantation est rendue.
    const undo = host._children.find((c) => c && c.id === "diffUndo");
    ok("transplantation : toast Annuler offert", !!undo && undo.hidden === false);
    await undo.onclick();
    await sleep(50);
    const restored = persistedReview(h);
    ok("transplantation (annulation) : la 2ᵉ revient (2/2) et la base transplantée est rendue",
      h.nav()?.count.textContent === "2/2" && restored[ids[0]] === undefined && restored[ids[1]]?.accepted === undefined,
      JSON.stringify({ count: h.nav()?.count.textContent, restored }));
    const nullOps = reviewOps(h).filter((op) => op.id === ids[0] && op.review === null);
    ok("transplantation (annulation) : review:null journalisé pour la base transplantée", nullOps.length === 1,
      JSON.stringify(reviewOps(h)));
    h.tag.onclick();
  }

  // 2. Une seule intervention : la dernière décision ferme la revue et le dit.
  {
    const before = "aa bb cc\n", after = "aa XX cc\n";
    const h = makeModuleHarness({ individualReview: true });
    h.cm.hasNativeMergeDiff = true;
    h.cm.showMergeDiff = onePoint;
    h.cm._v = after; h.dv.push(before, after);
    await sleep(50);
    h.tag.onclick();
    ok("intervention décidée (seule) : revue ouverte sur 1/1", h.nav()?.count.textContent === "1/1");
    decide(h, "accept", after);
    await sleep(50);
    ok("intervention décidée (seule) : la revue se ferme", h.dv.isShown() === false, JSON.stringify(h.notes));
    ok("intervention décidée (seule) : compteur à 0", h.nav()?.count.textContent === "0", h.nav()?.count.textContent);
    ok("intervention décidée (seule) : message « Toutes les modifications sont acceptées »",
      h.notes.some((note) => /Toutes les modifications sont acceptées/.test(note)), JSON.stringify(h.notes));
    ok("intervention décidée (seule) : l'éditeur est rendu (readOnly false)", h.cm._options.readOnly === false,
      JSON.stringify(h.cm._options));
  }

  // 3. « Ignorer » le dernier bloc : le texte revient à la base, plus aucun
  // bloc → l'intervention est décidée elle aussi.
  {
    const before = "aa bb cc\n", after = "aa XX cc\n";
    const h = makeModuleHarness({ individualReview: true });
    h.cm.hasNativeMergeDiff = true;
    h.cm.showMergeDiff = onePoint;
    h.cm._v = after; h.dv.push(before, after);
    await sleep(50);
    h.tag.onclick();
    h.cm.decidePassage = (kind) => ({ kind, current: h.cm.getValue(), text: before, base: before });
    h.fireKeydown({ altKey: true, metaKey: false, ctrlKey: false, code: "Backspace", key: "Backspace" });
    await sleep(50);
    ok("intervention décidée (refus) : le fichier est restauré", h.restored.at(-1) === before, JSON.stringify(h.restored));
    ok("intervention décidée (refus) : la revue se ferme, compteur à 0",
      h.dv.isShown() === false && h.nav()?.count.textContent === "0", JSON.stringify({ count: h.nav()?.count.textContent, notes: h.notes }));
    ok("intervention décidée (refus) : message « décidées », pas « acceptées »",
      h.notes.at(-1) === "Toutes les modifications sont décidées", JSON.stringify(h.notes));
  }

  // 4. Seule intervention, dernière décision : le toast Annuler reste offert
  // après la fermeture automatique et l'annulation rouvre la revue.
  {
    const before = "aa bb cc\n", after = "aa XX cc\n";
    const h = makeModuleHarness({ individualReview: true });
    const host = fakeReviewHost();
    h.cm.getWrapperElement = () => ({ parentElement: host });
    h.cm.hasNativeMergeDiff = true;
    h.cm.showMergeDiff = onePoint;
    h.cm._v = after; h.dv.push(before, after);
    await sleep(50);
    h.tag.onclick();
    decide(h, "accept", after);
    await sleep(50);
    const undo = host._children.find((c) => c && c.id === "diffUndo");
    ok("intervention décidée (seule) : toast Annuler offert après la fermeture", h.dv.isShown() === false && !!undo && undo.hidden === false,
      String(undo && undo.hidden));
    await undo.onclick();
    await sleep(50);
    ok("intervention décidée (seule, annulation) : la revue rouvre sur l'intervention (1/1)",
      h.dv.isShown() === true && h.nav()?.count.textContent === "1/1", JSON.stringify({ count: h.nav()?.count.textContent, notes: h.notes }));
    ok("intervention décidée (seule, annulation) : review:null journalisé",
      reviewOps(h).some((op: { review: null; }) => op.review === null), JSON.stringify(reviewOps(h)));
    h.tag.onclick();
  }
}

// ------------------------------------------------ toast Annuler (transitoire)
// Symptôme (Thierry 2026-09-11) : après « Garder », le bouton « Annuler »
// restait affiché. Contrat : il s'efface au bout de UNDO_GRACE_MS, à la
// navigation vers une autre intervention et à la fermeture de la revue.
async function undoToastTests() {
  const onePoint = () => [{ pos: { line: 0, ch: 0 }, ch: 0 }];
  const base = "aa bb cc\n", mid = "aa XX cc\n", last = "aa XX cc dd\n";
  const h = makeModuleHarness({ individualReview: true });
  const host = fakeReviewHost();
  h.cm.getWrapperElement = () => ({ parentElement: host });
  h.cm.hasNativeMergeDiff = true;
  h.cm.showMergeDiff = onePoint;
  h.cm._v = mid; h.dv.push(base, mid);
  h.cm._v = last; h.dv.push(mid, last);
  await sleep(50);
  h.tag.onclick();
  const decidePartial = () => {
    // base ajustée ≠ texte vivant : l'intervention reste, le toast s'affiche
    h.cm.decidePassage = (kind) => ({ kind, current: h.cm.getValue(), text: h.cm.getValue(), base: "aa XX cc\n" });
    h.fireKeydown({ altKey: true, metaKey: false, ctrlKey: false, code: "Enter", key: "Enter" });
  };
  decidePartial();
  await sleep(50);
  const undo = host._children.find((c) => c && c.id === "diffUndo");
  ok("toast Annuler : visible après une décision", !!undo && undo.hidden === false, JSON.stringify({ undo: !!undo, hidden: undo?.hidden }));
  const pending = [...h.timers.values()].filter((t) => t.d >= 1000);
  ok("toast Annuler : une minuterie d'effacement est armée (≥ 1 s, ≤ 10 s)",
    pending.length === 1 && pending[0].d <= 10000, JSON.stringify([...h.timers.values()].map((t) => t.d)));
  // Une re-décision avant l'échéance ré-arme UNE minuterie (pas d'accumulation).
  decidePartial();
  await sleep(50);
  ok("toast Annuler : une nouvelle décision ré-arme une seule minuterie",
    [...h.timers.values()].filter((t) => t.d >= 1000).length === 1 && undo.hidden === false,
    JSON.stringify([...h.timers.values()].map((t) => t.d)));
  h.runTimers();
  ok("toast Annuler : caché après le délai", undo.hidden === true, String(undo.hidden));
  // Après l'échéance, un rendu ou une mise à jour de la barre ne le ré-affiche pas.
  h.nav().prev.onclick(); h.nav().next.onclick();
  ok("toast Annuler : la navigation ne le ré-affiche pas", undo.hidden === true, String(undo.hidden));

  // Navigation vers une autre intervention : caché avant le délai.
  decidePartial();
  await sleep(50);
  ok("toast Annuler : visible à nouveau après une décision", undo.hidden === false);
  h.nav().prev.onclick(); // showStep(0)
  ok("toast Annuler : caché à la navigation (‹)", undo.hidden === true, String(undo.hidden));
  ok("toast Annuler : la minuterie est désarmée à la navigation", [...h.timers.values()].every((t) => t.d < 1000),
    JSON.stringify([...h.timers.values()].map((t) => t.d)));
  h.nav().next.onclick(); // retour sur la dernière (2/2)

  // Fermeture de la revue : caché avant le délai.
  decidePartial();
  await sleep(50);
  ok("toast Annuler : visible avant fermeture", undo.hidden === false);
  h.tag.onclick(); // toggle(false)
  ok("toast Annuler : caché à la fermeture", undo.hidden === true, String(undo.hidden));
  ok("toast Annuler : aucune minuterie résiduelle après fermeture", [...h.timers.values()].every((t) => t.d < 1000),
    JSON.stringify([...h.timers.values()].map((t) => t.d)));
}

// ------------------------------ ne se décide que l'agent (2026-12-23)
// « Tout refuser » remettait le texte d'avant l'agent, sur l'écran et sur le
// disque, et effaçait ce que l'auteur avait écrit depuis ; et ce que l'auteur
// tapait pendant la revue se montrait à lui comme une modification à accepter.
// La lecture des auteurs (`studio/core/review_authors.ts`) a ses propres
// essais ; ici, ce que le module en fait : texte comparé, texte écrit, base
// gardée, revue refermée, annulation.
async function onlyAgentIsDecidedTests() {
  const { textWithoutAgent, diffLines } = studioCore;
  const agent = { source: "external-reload", status: "applied" }, author = { source: "user-save", status: "applied" };
  const base = "Intro line here.\n\nNothing changes here.\n\nThe albedo fell by 12% over the decade.\n\nThe end stays as it was.\n";
  const mine = (text: string) => text.replace("The end stays as it was.", "The end stays as it was. Mine is new here.");
  const agentText = base.replace("The albedo fell by 12% over the decade.", "Over ten years, the surface became 12% darker.");
  const two = agentText.replace("Intro line here.", "The agent wrote another intro.");
  const typed = mine(agentText);
  const decided = "Toutes les modifications sont décidées";
  const setup = async (options: Record<string, any> = {}) => {
    const h = makeModuleHarness({ individualReview: true, headText: null, textWithoutAgent, ...options });
    const host = fakeReviewHost();
    h.cm.getWrapperElement = () => ({ parentElement: host });
    h.cm.hasNativeMergeDiff = true;
    // Un passage = des lignes changées de suite. Comme dans l'éditeur, l'ancien
    // texte suit ce que l'auteur tape.
    let old = "", follow: ((live: string) => string) | null = null;
    const passages = () => { if (follow) old = follow(h.cm._v); return diffLines(old, h.cm._v); };
    h.cm.showMergeDiff = (b: string, review) => {
      old = b; follow = review.follow;
      return passages().map(({ fromB }) => ({ pos: h.cm.posFromIndex(fromB), ch: fromB }));
    };
    h.cm.decidePassage = (kind: string, at: number) => {
      const range = passages()[at], live = h.cm._v;
      return kind === "reject"
        ? { kind, current: live, text: live.slice(0, range.fromB) + old.slice(range.fromA, range.toA) + live.slice(range.toB), base: old, range }
        : { kind, current: live, text: live, base: old.slice(0, range.fromA) + live.slice(range.fromB, range.toB) + old.slice(range.toA), range };
    };
    const undo = () => host._children.find((c) => c && c.id === "diffUndo");
    const refuseAll = async () => {
      host._children.find((c) => c && c.className === "dv-review-bar")._children[3].onclick({ preventDefault() {} });
      await sleep(50);
    };
    // ⌥↩ et ⌥⌫ sur le passage qui contient ces mots.
    const decide = async (kind: "accept" | "reject", inside: string) => {
      h.cm.currentPassage = () => passages().findIndex(({ fromB, toB }) => h.cm._v.slice(fromB, toB).includes(inside));
      const code = kind === "accept" ? "Enter" : "Backspace";
      h.fireKeydown({ altKey: true, metaKey: false, ctrlKey: false, code, key: code });
      await sleep(50);
    };
    /** L'agent écrit ce texte sur le disque ; la revue s'ouvre. */
    const agentWrites = async (text: string, before = h.cm._v) => { h.cm._v = text; h.dv.push(before, text, agent); await sleep(50); };
    const authorSaves = async (text: string) => { const before = h.cm._v; h.cm._v = text; h.dv.push(before, text, author); await sleep(50); };
    h.cm._v = base;
    await h.ctx.__tick();
    return { h, undo, refuseAll, decide, agentWrites, authorSaves, old: () => { passages(); return old; }, count: () => passages().length };
  };

  // 1. Ce que l'auteur tape va des deux côtés : jamais à accepter, enregistré ou non.
  {
    const { h, agentWrites, authorSaves, old, count } = await setup();
    await agentWrites(agentText);
    h.cm._v = typed;
    ok("ce que l'auteur tape n'est pas à décider", count() === 1 && old() === mine(base), JSON.stringify(old()));
    h.cm._v = agentText;
    await authorSaves(typed);
    ok("ce que l'auteur enregistre non plus", h.dv.isShown() === true && count() === 1 && old() === mine(base), JSON.stringify(old()));
  }

  // 2. Tout refuser : le passage de l'agent part, la phrase de l'auteur reste.
  for (const saved of [true, false]) {
    const { h, undo, agentWrites, authorSaves, refuseAll } = await setup(), when = saved ? "enregistré" : "à peine tapé";
    await agentWrites(agentText);
    if (saved) await authorSaves(typed); else h.cm._v = typed;
    await refuseAll();
    ok(`tout refuser : le texte de l'auteur, ${when}, reste à l'écran et sur le disque`,
      h.cm._v === mine(base) && h.restored.at(-1) === mine(base), JSON.stringify({ text: h.cm._v, restored: h.restored }));
    ok(`tout refuser, texte ${when} : la revue se ferme et le message le dit`,
      h.dv.isShown() === false && h.notes.at(-1) === decided, JSON.stringify(h.notes));
    // Annuler rend tout : le passage de l'agent, la revue, le fichier.
    await undo().onclick();
    await sleep(50);
    ok(`tout refuser, texte ${when}, puis Annuler : le texte de l'agent revient, le fichier aussi, la revue rouvre`,
      h.cm._v === typed && h.restored.at(-1) === typed && h.dv.isShown() === true, JSON.stringify({ text: h.cm._v, notes: h.notes }));
  }

  // 3. Sans rien de l'auteur : le texte d'avant l'agent.
  {
    const { h, agentWrites, refuseAll } = await setup();
    await agentWrites(agentText);
    await refuseAll();
    ok("tout refuser sans l'auteur : le texte d'avant l'agent revient", h.cm._v === base && h.restored.at(-1) === base, JSON.stringify(h.cm._v));
    ok("tout refuser sans l'auteur : message « décidées »", h.notes.at(-1) === decided, JSON.stringify(h.notes));
  }

  // 4. Refuser un passage où l'auteur a écrit au milieu : sa phrase reste, et
  // il n'y a plus rien à décider.
  const inside = (text: string) => text.replace("darker.", "darker. Mine is in the passage.");
  const kept = base.replace("decade.", "decade. Mine is in the passage.");
  {
    const { h, agentWrites, decide } = await setup();
    await agentWrites(agentText);
    h.cm._v = inside(agentText);
    await decide("reject", "Over ten");
    ok("refuser un passage : la phrase de l'auteur y reste", h.cm._v === kept && h.restored.at(-1) === kept, JSON.stringify(h.cm._v));
    ok("refuser un passage : la revue se ferme, plus rien de l'agent",
      h.dv.isShown() === false && h.notes.at(-1) === decided, JSON.stringify(h.notes));
  }

  // 5. Deux passages de l'agent : on en refuse un, l'autre reste à décider ;
  // une nouvelle écriture de l'agent se lit sur la base ajustée, puis tout
  // refuser rend le texte de l'auteur seul.
  {
    const marks: { kind: string; text: string }[][] = [];
    const { h, agentWrites, decide, refuseAll, old } = await setup({ onMarks: (list) => marks.push(list) });
    await agentWrites(two);
    h.cm._v = inside(two);
    await decide("reject", "Over ten");
    ok("refuser un passage sur deux : l'autre reste à décider",
      h.cm._v === kept.replace("Intro line here.", "The agent wrote another intro.") && h.dv.isShown() === true
      && h.notes.at(-1) === "Passage refusé", JSON.stringify({ text: h.cm._v, notes: h.notes }));
    ok("refuser un passage sur deux : la base garde la phrase de l'auteur", old() === kept, JSON.stringify(old()));
    ok("refuser un passage sur deux : la Lecture ne marque que l'agent", marks.at(-1)!.some(({ text }) => text.includes("agent"))
      && !marks.at(-1)!.some(({ text }) => text.includes("Mine")), JSON.stringify(marks.at(-1)));
    await agentWrites(h.cm._v.replace("The end stays as it was.", "The end was changed by the agent too."));
    await refuseAll();
    ok("tout refuser après une décision en route : seul le texte de l'auteur reste", h.cm._v === kept, JSON.stringify(h.cm._v));
  }

  // 6. Accepter le dernier passage de l'agent ferme la revue, même si l'auteur
  // a écrit ailleurs : ses propres phrases ne sont pas à accepter.
  {
    const { h, agentWrites, decide } = await setup();
    await agentWrites(agentText);
    h.cm._v = typed;
    await decide("accept", "Over ten");
    ok("accepter le dernier passage de l'agent : la revue se ferme", h.cm._v === typed && h.dv.isShown() === false
      && h.notes.at(-1) === "Toutes les modifications sont acceptées", JSON.stringify(h.notes));
  }

  // 7. L'auteur remet lui-même l'ancien texte : une revue ouverte sur rien ne
  // dirait rien. Elle se referme, et le compteur aussi.
  {
    const { h, agentWrites, authorSaves } = await setup();
    await agentWrites(agentText);
    await authorSaves(base);
    ok("l'auteur a remis l'ancien texte : plus rien à décider", h.dv.isShown() === false
      && h.notes.at(-1) === "Plus rien à décider" && h.nav()?.count.textContent === "0", JSON.stringify({ notes: h.notes, count: h.nav()?.count.textContent }));
  }

  // 8. ⌘Z après un refus rend le texte ET le passage à décider : il ne passe
  // pas pour écrit par l'auteur.
  {
    const { h, agentWrites, decide, refuseAll, count } = await setup();
    await agentWrites(two);
    await decide("reject", "Over ten");
    await h.undoTyping(two);
    ok("⌘Z après un refus, revue ouverte : le passage est de nouveau à décider", h.dv.isShown() === true && count() === 2, String(count()));
    await refuseAll();
    ok("⌘Z après un refus, puis tout refuser : le texte d'avant l'agent", h.cm._v === base, JSON.stringify(h.cm._v));
  }
  {
    const { h, agentWrites, authorSaves, decide, old, count } = await setup();
    await agentWrites(agentText);
    await authorSaves(typed);
    await decide("reject", "Over ten");
    ok("⌘Z, avant : le refus a refermé la revue", h.dv.isShown() === false);
    await h.undoTyping(typed);
    ok("⌘Z après le refus qui a refermé la revue : elle rouvre sur ce passage",
      h.dv.isShown() === true && count() === 1 && old() === mine(base), JSON.stringify({ shown: h.dv.isShown(), old: old() }));
  }

  // 9. Ce qu'on a accepté entre-temps le reste : ⌘Z ne rend que le passage refusé.
  for (const others of ["reste ouverte", "se referme"]) {
    const { h, agentWrites, decide, old, count } = await setup();
    const three = others === "reste ouverte" ? two.replace("Nothing changes here.", "The agent touched this too.") : two;
    await agentWrites(three);
    await decide("reject", "Over ten");
    const refused = h.cm._v;
    await decide("accept", "another intro");
    ok(`⌘Z après un refus puis une acceptation : la revue ${others}`, h.dv.isShown() === (others === "reste ouverte"), String(h.dv.isShown()));
    await h.undoTyping(three);
    ok(`⌘Z après un refus puis une acceptation (la revue ${others}) : seul le refus est repris`,
      h.dv.isShown() === true && count() === (others === "reste ouverte" ? 2 : 1)
      && old() === (others === "reste ouverte" ? refused.replace("The agent touched this too.", "Nothing changes here.") : refused), JSON.stringify(old()));
  }

  // 10. Lecture impossible : on revient au refus simple, sans bloquer.
  {
    const { h, agentWrites, refuseAll } = await setup({ textWithoutAgent: () => { throw new Error("essai"); } });
    const error = h.ctx.console.error;
    h.ctx.console.error = () => {};
    try {
      await agentWrites(agentText);
      await refuseAll();
    } finally { h.ctx.console.error = error; }
    ok("lecture des auteurs en échec : le refus simple reste possible", h.cm._v === base && h.restored.at(-1) === base, JSON.stringify(h.cm._v));
  }

  // 11. Fichier aux fins de ligne Windows : la lecture se fait en lignes simples.
  {
    const { h, refuseAll } = await setup();
    const crlf = (text: string) => text.replace(/\n/g, "\r\n");
    h.cm._v = agentText; h.dv.push(crlf(base), crlf(agentText), agent);
    await sleep(50);
    h.cm._v = typed;
    await refuseAll();
    ok("tout refuser, fins de ligne Windows : le texte de l'auteur reste, sans retour chariot", h.cm._v === mine(base), JSON.stringify(h.cm._v));
  }
}

// ----------------------------------- revue cumulée des passages d'agent (2026-10-18)
// Diff unifié (maquette A) : toutes les écritures d'agent non décidées se
// voient et se décident ensemble dans le texte vivant, avec une barre en bas
// du volet (Tout refuser / Tout accepter). Les sauvegardes de l'auteur
// d'avant la première écriture d'agent n'entrent pas dans la revue.
async function cumulativeReviewTests() {
  const onePoint = () => [{ pos: { line: 0, ch: 0 }, ch: 0 }];
  const agent = { source: "external-reload", status: "applied" };
  const reviewBar = (host) => host._children.find((c) => c && c.className === "dv-review-bar");
  const setup = () => {
    const h = makeModuleHarness({ individualReview: true });
    const host = fakeReviewHost();
    h.cm.getWrapperElement = () => ({ parentElement: host });
    h.cm.hasNativeMergeDiff = true;
    const compared: string[] = [];
    h.cm.showMergeDiff = (b) => { compared.push(b); return [...onePoint(), { pos: { line: 2, ch: 0 }, ch: 9 }]; };
    return { h, host, compared };
  };

  // 1. Deux écritures d'agent : la revue compare au texte d'avant la première.
  {
    const base = "p1\n\np2\n", mid = "P1\n\np2\n", last = "P1\n\nP2\n";
    const { h, host, compared } = setup();
    h.cm._v = mid; h.dv.push(base, mid, agent);
    h.cm._v = last; h.dv.push(mid, last, agent);
    await sleep(50);
    ok("revue cumulée : ouverte d'elle-même sur 2/2", h.dv.isShown() === true && h.nav()?.count.textContent === "2/2",
      JSON.stringify({ shown: h.dv.isShown(), count: h.nav()?.count.textContent }));
    ok("revue cumulée : base = texte d'avant la première écriture d'agent", compared.at(-1) === base, JSON.stringify(compared));
    const bar = reviewBar(host);
    ok("revue cumulée : barre affichée avec l'auteur et le nombre de passages",
      !!bar && bar.hidden === false && bar._children[0].textContent === "Agent · 2 passages"
        && bar._children[1]._children[1].textContent === "1 / 2", JSON.stringify(bar && { hidden: bar.hidden, who: bar._children[0].textContent }));
    const acceptAll = h.group._children.find((c) => c && c.id === "diffAcceptAll");
    ok("revue cumulée : le Tout accepter du haut s'efface pendant la revue", acceptAll.hidden === true, String(acceptAll.hidden));
    h.tag.onclick();
    ok("revue cumulée : barre masquée à la fermeture", bar.hidden === true, String(bar.hidden));
  }

  // 2. Décision partielle puis nouvelle écriture d'agent : la base ajustée tient.
  {
    const base = "p1\n\np2\n\np3\n", mid = "P1\n\np2\n\np3\n", last = "P1\n\nP2\n\np3\n", third = "P1\n\nP2\n\nP3\n";
    const adjusted = "P1\n\np2\n\np3\n";
    const { h, compared } = setup();
    h.cm._v = mid; h.dv.push(base, mid, agent);
    h.cm._v = last; h.dv.push(mid, last, agent);
    await sleep(50);
    h.cm.decidePassage = (k) => ({ kind: k, current: h.cm.getValue(), text: h.cm.getValue(), base: adjusted });
    h.fireKeydown({ altKey: true, metaKey: false, ctrlKey: false, code: "Enter", key: "Enter" });
    await sleep(50);
    ok("revue cumulée : décision partielle, la revue reste ouverte (2/2)", h.dv.isShown() === true && h.nav()?.count.textContent === "2/2",
      h.nav()?.count.textContent);
    h.cm._v = third; h.dv.push(last, third, agent);
    await sleep(50);
    ok("revue cumulée : une nouvelle écriture repart de la base ajustée", compared.at(-1) === adjusted && h.nav()?.count.textContent === "3/3",
      JSON.stringify({ compared, count: h.nav()?.count.textContent }));
    h.tag.onclick();
  }

  // 3. Une sauvegarde de l'auteur AVANT l'agent reste hors de la revue.
  {
    const base = "p1\n\np2\n", saved = "p1 ok\n\np2\n", agentText = "p1 ok\n\nP2\n";
    const { h, compared } = setup();
    h.cm._v = saved; h.dv.push(base, saved);
    h.cm._v = agentText; h.dv.push(saved, agentText, agent);
    await sleep(50);
    ok("revue cumulée : la sauvegarde de l'auteur d'avant l'agent n'est pas à décider", compared.at(-1) === saved, JSON.stringify(compared));
    h.tag.onclick();
  }

  // 4. Tout accepter (barre) : chaque passage d'agent est décidé, la revue se
  // ferme, aucun fichier n'est écrit ; Annuler rend les deux interventions.
  {
    const base = "p1\n\np2\n", mid = "P1\n\np2\n", last = "P1\n\nP2\n";
    const { h, host } = setup();
    h.cm._v = mid; h.dv.push(base, mid, agent);
    h.cm._v = last; h.dv.push(mid, last, agent);
    await sleep(50);
    const ids = persistedInterventions(h).map((it) => it.id);
    const bar = reviewBar(host);
    const acceptBtn = bar._children[4];
    acceptBtn.onclick({ preventDefault() {} });
    await sleep(50);
    const saved = persistedReview(h);
    ok("revue cumulée (tout accepter) : les deux interventions sont acceptées",
      saved[ids[0]]?.accepted === true && saved[ids[1]]?.accepted === true, JSON.stringify(saved));
    ok("revue cumulée (tout accepter) : revue fermée, compteur à 0, rien d'écrit",
      h.dv.isShown() === false && h.nav()?.count.textContent === "0" && h.restored.length === 0,
      JSON.stringify({ count: h.nav()?.count.textContent, restored: h.restored }));
    ok("revue cumulée (tout accepter) : message « acceptées »", h.notes.at(-1) === "Toutes les modifications sont acceptées", JSON.stringify(h.notes));
    const undo = host._children.find((c) => c && c.id === "diffUndo");
    await undo.onclick();
    await sleep(50);
    const restoredState = persistedReview(h);
    ok("revue cumulée (annulation) : les deux interventions reviennent à décider (2/2)",
      h.dv.isShown() === true && h.nav()?.count.textContent === "2/2" && !restoredState[ids[0]] && !restoredState[ids[1]],
      JSON.stringify({ count: h.nav()?.count.textContent, restoredState }));
    h.tag.onclick();
  }

  // 5. Tout refuser (barre) : le fichier revient au texte d'avant l'agent.
  {
    const base = "p1\n\np2\n", mid = "P1\n\np2\n", last = "P1\n\nP2\n";
    const { h, host } = setup();
    h.cm._v = mid; h.dv.push(base, mid, agent);
    h.cm._v = last; h.dv.push(mid, last, agent);
    await sleep(50);
    reviewBar(host)._children[3].onclick({ preventDefault() {} });
    await sleep(50);
    ok("revue cumulée (tout refuser) : fichier restauré au texte d'avant l'agent",
      h.restored.at(-1) === base && h.cm.getValue() === base, JSON.stringify(h.restored));
    ok("revue cumulée (tout refuser) : revue fermée, message « décidées »",
      h.dv.isShown() === false && h.notes.at(-1) === "Toutes les modifications sont décidées", JSON.stringify(h.notes));
  }
}

// -------------------------------------------------------------------- run all
try {
  await serverTests();
  await moduleTests();
  await readingMarksTests();
  editorCallSiteTests();
  commitComposerContractTests();
  await latexStudioTests();
  await timelineTests();
  await individualReviewCardTests();
  await durableReviewTests();
  await reviewCompletionTests();
  await cumulativeReviewTests();
  await onlyAgentIsDecidedTests();
  await undoToastTests();
  if (CONTRACT_FAILURES.length)
    throw new Error(`${CONTRACT_FAILURES.length} explicit intervention contract assertion(s) failed`);
  console.log(`diff suite: ok (${passed} tests)`);
  console.log(`diff suite: todo (${TODOS.length})`);
} catch (e) {
  console.error(String(e.message || e));
  console.error(`diff suite: ÉCHEC après ${passed} tests verts`);
  console.log(`diff suite: todo (${TODOS.length})`);
  process.exit(1);
}

import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";

const bundle = await readFile(new URL("../../assets/studio_runtime.bundle.js", import.meta.url), "utf8");

function createHarness({search = "", hash = "", stored = {}}: Record<string, any> = {}) {
  const fetchCalls = [];
  const postMessages = [];
  const classes = new Set();
  const values = new Map(Object.entries(stored));
  const listeners: [string, (event: unknown) => void][] = [];
  const location = {
    search,
    hash,
    href: `http://127.0.0.1:3000/latex_studio.html${search}${hash}`,
    origin: "http://127.0.0.1:3000",
  };
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value) => values.set(key, String(value)),
  };
  const window: Record<string, any> = {
    location,
    localStorage: storage,
    sessionStorage: storage,
    document: {documentElement: {classList: {add: (name) => classes.add(name)}}},
    fetch: (input, init?) => {
      fetchCalls.push({input, init});
      return Promise.resolve({ok: true});
    },
    top: {postMessage: (payload, target) => postMessages.push({payload, target})},
    addEventListener: (kind: string, run: (event: unknown) => void) => listeners.push([kind, run]),
  };
  window.window = window;
  const context = vm.createContext({window, document: window.document, location, URL, URLSearchParams, Request, console});
  vm.runInContext(bundle, context);
  return {runtime: context.AtelierStudioRuntime, window, fetchCalls, postMessages, classes, values, listeners};
}

test("token runtime authenticates same-origin requests exactly once", async () => {
  // Plan 062 étape 5 : le jeton arrive par le fragment (jamais la query de la
  // navigation initiale), et n'est réinjecté en query que pour les requêtes
  // internes same-origin de la page (compromis documenté).
  const harness = createHarness({search: "?path=paper.tex", hash: "#atelier_token=secret"});
  harness.runtime.bootstrap({tokenFetch: true});
  harness.runtime.bootstrap({tokenFetch: true});
  await harness.window.fetch("/code?path=paper.tex");
  await harness.window.fetch("https://example.org/code?path=paper.tex");

  assert.equal(harness.window.__tokq, "&token=secret");
  assert.equal(harness.fetchCalls[0].input, "/code?path=paper.tex&token=secret");
  assert.equal(harness.fetchCalls[1].input, "https://example.org/code?path=paper.tex");
});

test("token runtime never reads a token from the query string", async () => {
  // Régression SEC-08 : si un ancien lien porte encore ?token=… (transition),
  // il ne doit pas être consommé par erreur — seul le fragment fait foi.
  const harness = createHarness({search: "?path=paper.tex&token=leaked-in-url"});
  harness.runtime.bootstrap({tokenFetch: true});
  await harness.window.fetch("/code?path=paper.tex");

  assert.equal(harness.window.__tokq, "");
  assert.equal(harness.fetchCalls[0].input, "/code?path=paper.tex");
});

test("host bridge persists the iframe nonce and adds it to every message", () => {
  const harness = createHarness({hash: "#atelier_nonce=abc-123"});
  harness.runtime.bootstrap({hostBridge: true, tokenFetch: false});
  harness.window.__atelierPost({type: "atelier-open-pdf", pdf: "paper.pdf"});

  assert.equal(harness.values.get("atelier_nonce"), "abc-123");
  assert.deepEqual(JSON.parse(JSON.stringify(harness.postMessages)), [{
    payload: {type: "atelier-open-pdf", pdf: "paper.pdf", nonce: "abc-123"},
    target: "*",
  }]);
});

test("⇧Tab reprend son nom là où le moteur ne le dit pas, et lui seul", () => {
  const harness = createHarness();
  harness.runtime.bootstrap({tokenFetch: false});
  harness.runtime.bootstrap({tokenFetch: false});
  assert.deepEqual(harness.listeners.map(([kind]) => kind), ["keydown", "keyup"]);
  // Comme dans WebKitGTK : `key` est un accesseur, et ne dit rien de ⇧Tab ni d'une touche morte.
  const press = (code: string) => {
    const event = Object.create({get key() { return "Unidentified"; }}, {code: {value: code}});
    harness.listeners[0][1](event);
    return event.key;
  };
  assert.equal(press("Tab"), "Tab");
  assert.equal(press("BracketLeft"), "Unidentified");
});

test("LaTeX startup policy prevents split-view flash unless explicitly enabled", () => {
  const editorOnly = createHarness();
  editorOnly.runtime.bootstrap({latexDisplayPolicy: true, tokenFetch: false});
  assert.equal(editorOnly.classes.has("tex-editor-only"), true);

  const split = createHarness({stored: {texPdfVisible: "1"}});
  split.runtime.bootstrap({latexDisplayPolicy: true, tokenFetch: false});
  assert.equal(split.classes.has("tex-editor-only"), false);

  const pdf = createHarness({search: "?mode=pdf"});
  pdf.runtime.bootstrap({latexDisplayPolicy: true, tokenFetch: false});
  assert.equal(pdf.classes.has("tex-editor-only"), false);
});

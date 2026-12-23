import test from "node:test";
import type {TestContext} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import {JSDOM} from "jsdom";
import type {DocxShow, DocxState, DocxStep, DocxVersion, DocxVersionList, DocxVersionsApi, DocxVersionsHost} from "../../src/browser/docx_versions.ts";

// Le fil est en temps universel, la liste à l'heure de l'utilisateur.
process.env.TZ = "America/Toronto";

const source = await readFile(new URL("../../assets/docx_versions.js", import.meta.url), "utf8");
const module = {exports: {} as DocxVersionsApi};
vm.runInThisContext(`(function (module, exports) {${source}\n})`, {filename: "docx_versions.js"})(module, module.exports);
const {sections, origin, facts, gist, dated, spoken, same, create} = module.exports;

const NOW = new Date("2026-12-23T19:32:00Z"); // 14:32 à Montréal
let serial = 0;
/** Une version ; chaque état a sa révision. */
const version = (at: string, o: Partial<DocxVersion> = {}): DocxVersion => ({
  rev: `r${++serial}`, at, start: at, from: "avant", kind: "travail", hands: [{source: "panneau", author: ""}],
  name: "", counts: {retouche: 1}, steps: 0, changes: 0, comments: 0, label: "", to: "", current: false, ...o,
});
const agent = (author: string) => ({source: "agent", author});
const outside = (author: string) => ({source: "dehors", author});

// ------------------------------------------------------------- les mots

test("les versions se rangent par jour, puis par mois, à l'heure d'ici", () => {
  const rows = ["2026-12-24T03:30:00Z", "2026-12-23T16:05:00Z", "2026-12-22T22:40:00Z", "2026-12-21T20:31:00Z", "2026-12-05T15:00:00Z", "2026-12-01T15:00:00Z",
    "2026-11-28T19:02:00Z", "2025-11-12T15:00:00Z"].map((at) => version(at));
  assert.deepEqual(sections(rows, new Date("2026-12-24T04:00:00Z")).map((s) => [s.label, s.near, s.rows.length]), [
    ["Aujourd’hui", true, 2], ["Hier", true, 1], ["Lundi 21 décembre", true, 1], ["Plus tôt en décembre", false, 2], ["Novembre", false, 1], ["Novembre 2025", false, 1]]);
  // Rien de ce mois-ci au-dessus : le mois tout court.
  assert.deepEqual(sections([version("2026-12-02T15:00:00Z")], NOW).map((s) => s.label), ["Décembre"]);
  assert.deepEqual(sections([], NOW), []);
});

test("une nuit de changement d'heure ne décale pas les jours", () => {
  const rows = ["2026-03-08T05:30:00Z", "2026-03-08T04:30:00Z"].map((at) => version(at)); // dimanche 0 h 30, samedi 23 h 30
  assert.deepEqual(sections(rows, new Date("2026-03-09T12:00:00Z")).map((s) => s.label), ["Hier", "Samedi 7 mars"]);
});

test("la date d'une version se lit comme on la dit", () => {
  assert.equal(dated("2026-12-23T16:05:00Z", NOW), "Aujourd’hui, 11\u00a0h\u00a005");
  assert.equal(dated("2026-12-22T22:40:00Z", NOW), "Hier, 17\u00a0h\u00a040");
  assert.equal(dated("2026-11-28T19:02:00Z", NOW), "28 novembre, 14\u00a0h\u00a002");
  assert.equal(dated("2025-11-01T18:02:00Z", NOW), "1er novembre 2025, 14\u00a0h\u00a002");
  assert.equal(spoken("2026-12-21T20:31:00Z", NOW), "21 déc. à 15\u00a0h\u00a031");
  assert.equal(spoken("2025-12-21T14:05:00Z", NOW), "21 déc. 2025 à 09\u00a0h\u00a005");
  assert.equal(dated("", NOW) + spoken("n'importe quoi", NOW), "");
});

test("chaque version dit de qui elle vient", () => {
  const me = "Thierry Laurent";
  assert.equal(origin(version("a"), me), "Toi");
  assert.equal(origin(version("a", {hands: [agent("Claude")]}), me), "Claude");
  assert.equal(origin(version("a", {hands: [agent("Claude"), {source: "panneau", author: ""}]}), me), "Toi et Claude");
  assert.equal(origin(version("a", {hands: [agent("Claude"), agent("Codex"), {source: "panneau", author: ""}]}), me), "Toi, Claude et Codex");
  assert.equal(origin(version("a", {kind: "retour"}), me), "Version restaurée");
  const got = (author: string, label = "") => version("a", {kind: "dehors", hands: [outside(author)], label});
  assert.equal(origin(got("Marie Roy", "Word"), me), "Reçue de Marie Roy");
  assert.equal(origin(got("Marie Roy"), me, true), "Reçue de Marie Roy");
  assert.equal(origin(got("Thierry", "Word"), me, true), "Document d’origine");
  assert.equal(origin(got("thierry  laurent", "Word"), me), "Enregistrée dans Word");
  assert.equal(origin(got(""), me), "Modifiée hors d’Atelier");
  assert.ok(same("Thierry", me) && !same("Thierr", me) && !same("", me));
});

test("chaque version dit ce qu'elle contient, le plus fréquent d'abord", () => {
  const said = (counts: Record<string, number>) => facts(version("a", {counts}));
  assert.equal(said({figure: 1, retouche: 18}), "18 retouches, 1 figure");
  assert.equal(said({"retouches groupées": 2, retouche: 1}), "3 retouches");
  assert.equal(said({annuler: 9, retouche: 2, tableau: 1, accepter: 3}), "3 suivis acceptés, 2 retouches, 1 retouche de tableau");
  assert.equal(said({annuler: 1}), "1 annulation");
  assert.equal(said({"tout accepter": 1}), "tout accepté");
  assert.equal(said({"geste nouveau": 2}), "2 geste nouveau");
  assert.equal(said({retouche: 1200}).replace(/\s/g, " "), "1 200 retouches");
  assert.equal(said({}), "Fin de séance");
  const got = (changes: number, comments: number) => facts(version("a", {kind: "dehors", changes, comments}));
  assert.deepEqual([got(21, 7), got(1, 0), got(0, 0)], ["21 modifications, 7 commentaires", "1 modification", "Sans suivi ni commentaire"]);
  assert.equal(facts(version("a", {kind: "dehors", steps: 3})), "3 enregistrements");
  assert.equal(facts(version("a", {kind: "retour", label: "Envoyée à Marie", to: "2026-12-21T20:31:00Z"})), "« Envoyée à Marie »");
  assert.match(facts(version("a", {kind: "retour", to: "2026-12-21T20:31:00Z"})), /^Celle du 21 déc\. /);
});

test("une retouche se dit par son passage, sinon par sa sorte", () => {
  const step = (o: Partial<DocxStep>): DocxStep => ({rev: "r", at: "a", kind: "pas", label: "retouche", ...o});
  assert.deepEqual(gist(step({text: "480"})), {lead: "", quote: "480", gone: false});
  assert.deepEqual(gist(step({text: "larger", gone: true})), {lead: "", quote: "larger", gone: true});
  assert.equal(gist(step({label: "tableau"})).lead, "Retouche de tableau");
  assert.equal(gist(step({kind: "annule", label: "mise en forme"})).lead, "Annulé : mise en forme");
  assert.deepEqual(gist(step({kind: "retabli", text: "480"})), {lead: "Rétabli", quote: "480", gone: false});
  assert.deepEqual(gist(step({kind: "dehors", label: "Word"})), {lead: "Enregistrée dans Word", quote: "", gone: false});
});

// ----------------------------------------------------------- le panneau

/** Un moment à `h` heures et `m` minutes aujourd'hui (la liste compare à l'heure vraie). */
const today = (h: number, m = 0) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString(); };
/** Laisse finir ce qui est en route. */
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

/** Le panneau dans une page, avec un éditeur de paille qui note ce qu'on lui demande. */
async function bench(t: TestContext, rows: DocxVersion[], o: Partial<DocxVersionsHost> = {}) {
  const dom = new JSDOM('<textarea id="page"></textarea><div id="bar" hidden></div><aside id="panel"></aside>', {pretendToBeVisual: true});
  const doc: Document = dom.window.document;
  dom.window.Element.prototype.scrollIntoView = () => {};
  doc.hasFocus = () => true; // jsdom dit non le temps que le clavier passe d'un champ à l'autre
  const before = [globalThis.document, globalThis.window] as const;
  Object.assign(globalThis, {document: doc, window: dom.window});
  t.after(() => { Object.assign(globalThis, {document: before[0], window: before[1]}); dom.window.close(); });
  const log: string[] = [];
  const list: DocxVersionList = {rows, more: 0, revision: "d1"};
  const steps = new Map<string, DocxStep[]>();
  let menu: {label: string; on?: boolean; disabled?: boolean; run: () => void}[] = [];
  const host: DocxVersionsHost = {
    panel: doc.getElementById("panel")!, bar: doc.getElementById("bar")!,
    me: () => "Thierry", color: (a) => (/claude/i.test(a) ? "violet" : "brun"), icon: (k) => `<svg data-i="${k}"></svg>`,
    list: async (limit) => { log.push(`liste ${limit}`); return structuredClone(list); },
    steps: async (s) => { log.push(`retouches ${s.rev}`); return steps.get(s.rev) || []; },
    show: async (s: DocxState, show: DocxShow, step: boolean) => { log.push(`montre ${s.rev} ${show}${step ? " seule" : ""}`); return show; },
    leave: (to) => { log.push({here: "quitte", back: "quitte, revient", type: "quitte, écrit"}[to]); },
    name: async (s, name) => { log.push(`nomme ${s?.rev ?? "maintenant"} « ${name} »`); },
    restore: async (s) => { log.push(`restaure ${s.rev}`); return true; },
    copy: async (s) => { log.push(`copie ${s.rev}`); },
    menu: (_, items) => { menu = items; },
    walk: (dir) => { log.push(`va ${dir}`); }, tell: (text) => { log.push(`dit ${text}`); }, close: () => { log.push("ferme"); },
    ...o,
  };
  const panel = create(host);
  await panel.open(false);
  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => doc.querySelector<T>(sel)!;
  const items = () => Array.from(doc.querySelectorAll<HTMLElement>('[role="treeitem"]'));
  const words = (el: Element | null) => (el?.textContent || "").replace(/\s+/g, " ").trim();
  return {
    doc, log, list, steps, panel, $, items, words,
    menu: () => menu,
    /** La liste comme on la lit, « > » devant ce qui est choisi. */
    lines: () => Array.from(doc.querySelectorAll(".ver-j,[role=treeitem]")).map((el) => (el.classList.contains("ver-j") ? `— ${words(el)}`
      : `${el.classList.contains("sel") ? "> " : ""}${el.getAttribute("aria-level") === "2" ? "· " : ""}${[".ver-t b", "time", ".ver-d", ":scope > span:not(.ver-g,.ver-x)"].map((s) => words(el.querySelector(s))).filter(Boolean).join(" | ")}`)),
    click: async (el: Element) => { el.dispatchEvent(new dom.window.MouseEvent("click", {bubbles: true, cancelable: true})); await settle(); },
    twice: async (el: Element) => { el.dispatchEvent(new dom.window.MouseEvent("dblclick", {bubbles: true, cancelable: true})); await settle(); },
    press: async (key: string) => { doc.activeElement!.dispatchEvent(new dom.window.KeyboardEvent("keydown", {key, bubbles: true, cancelable: true})); await settle(); },
    /** Ce qu'on a demandé depuis la dernière fois. */
    asked: () => log.splice(0),
  };
}

test("la liste se lit d'un coup : maintenant, puis les versions, par jour", async (t) => {
  const b = await bench(t, [
    version(today(0, 5), {hands: [agent("Claude")], counts: {retouche: 3}, steps: 3, current: true}),
    version(today(0, 4), {kind: "dehors", hands: [outside("Marie <Roy>")], changes: 21, comments: 7, label: "Word"}),
    version("2025-03-04T15:00:00Z", {name: "Premier jet", counts: {}}),
    version("2025-03-02T15:00:00Z", {kind: "dehors", hands: [outside("Thierry")], from: ""}),
  ]);
  assert.deepEqual(b.lines(), ["> Maintenant", "— Aujourd’hui", "Claude | 00 h 05 | 3 retouches", "Reçue de Marie <Roy> | 00 h 04 | 21 modifications, 7 commentaires",
    "— Mars 2025", "Premier jet | 4 mars | Toi, fin de séance", "Document d’origine | 2 mars | Sans suivi ni commentaire"]);
  assert.deepEqual(b.items().map((el) => el.querySelector("svg")?.dataset.i || ""), ["", "right", "got", "tag", "got"]);
  assert.deepEqual(b.asked(), ["liste 200"]);
  assert.equal(b.$("#bar").hidden, true);
  assert.equal(b.items().filter((el) => el.tabIndex === 0).length, 1, "un seul arrêt de Tab dans la liste");
});

test("cliquer une version la montre ; la barre dit laquelle, et offre d'y revenir", async (t) => {
  const old = version(today(0, 5), {hands: [agent("Claude")], counts: {retouche: 3}});
  const b = await bench(t, [version(today(0, 9), {current: true}), old]);
  b.asked();
  await b.click(b.items()[2]);
  assert.deepEqual(b.asked(), [`montre ${old.rev} changes`]);
  assert.equal(b.$("#bar").hidden, false);
  assert.equal(b.words(b.$("#bar h1")), "Aujourd’hui, 00 h 05");
  assert.equal(b.words(b.$("#bar .qui")), "Claude, 3 retouches");
  assert.equal(b.words(b.$("#bar .cnt")), "Texte inchangé");
  b.panel.count(-1, 3);
  assert.equal(b.words(b.$("#bar .cnt")), "– / 3");
  b.panel.count(1, 3);
  assert.equal(b.words(b.$("#bar .cnt")), "2 / 3");
  await b.click(b.$('#bar [data-a="next"]'));
  await b.click(b.$('#bar [data-a="copy"]'));
  assert.deepEqual(b.asked(), ["va 1", `copie ${old.rev}`]);
  // Montrer autre chose.
  await b.click(b.$('#bar [data-a="show"]'));
  assert.deepEqual(b.menu().map((i) => [i.label, !!i.on, !!i.disabled]), [["Ce qu’elle a changé", true, false], ["Ce qui a changé depuis", false, false], ["Le document tel qu’il était", false, false]]);
  b.menu()[2].run();
  await settle();
  assert.deepEqual(b.asked(), [`montre ${old.rev} whole`]);
  assert.equal(b.words(b.$('#bar [data-a="show"]')), "Tel quel");
  // Y revenir : la liste est relue, et l'on est au document.
  await b.click(b.$('#bar [data-a="restore"]'));
  assert.deepEqual(b.asked(), [`restaure ${old.rev}`, "liste 200"]);
  assert.equal(b.$("#bar").hidden, true);
  assert.equal(b.lines()[0], "> Maintenant");
});

test("un travail dans Word se déplie enregistrement par enregistrement", async (t) => {
  const word = version(today(0, 7), {kind: "dehors", hands: [outside("Thierry")], label: "Word", steps: 2, changes: 4});
  const b = await bench(t, [version(today(0, 9), {current: true}), word, version(today(0, 1))]);
  assert.equal(b.lines()[3], "Enregistrée dans Word | 00 h 07 | 4 modifications");
  const fold = b.items()[2].querySelector<HTMLElement>('[data-a="fold"]')!;
  assert.deepEqual([fold.dataset.tooltip, fold.getAttribute("aria-label")], ["Ses 2 enregistrements, un à un", "Voir les enregistrements"]);
  b.steps.set(word.rev, [
    {rev: word.rev, at: word.at, kind: "dehors", author: "Thierry", label: "Word", changes: 4},
    {rev: "avant", at: today(0, 6), kind: "dehors", author: "Thierry", label: "Word"},
  ]);
  await b.click(fold);
  assert.deepEqual(b.lines().slice(4, 6), ["· 00 h 07 | Enregistrée dans Word", "· 00 h 06 | Enregistrée dans Word"]);
  await b.click(b.items()[4]);
  assert.equal(b.words(b.$("#bar .qui")), "Enregistrée dans Word, sans suivi ni commentaire");
  await b.click(b.items()[3]);
  assert.equal(b.words(b.$("#bar .qui")), "Enregistrée dans Word, 4 modifications");
});

test("un double clic ne demande pas deux fois la même version", async (t) => {
  const old = version(today(0, 5), {steps: 2}), b = await bench(t, [version(today(0, 9), {current: true}), old]);
  b.asked();
  await b.click(b.items()[2]);
  await b.click(b.items()[2]);
  assert.deepEqual(b.asked(), [`montre ${old.rev} changes`]);
  // La version a grandi : la même rangée, un autre état.
  b.list.rows[1] = {...old, rev: "plus tard", at: today(0, 6)};
  b.panel.saved("d2");
  await settle();
  b.asked();
  await b.click(b.items()[2]);
  assert.deepEqual(b.asked(), ["montre plus tard changes"]);
  // Repartie, elle se redemande.
  b.panel.escape();
  await b.click(b.items()[2]);
  assert.deepEqual(b.asked(), ["quitte, écrit", "montre plus tard changes"]);
});

test("la version d'aujourd'hui ne se restaure pas, la première n'a rien avant elle", async (t) => {
  const b = await bench(t, [version(today(0, 9), {current: true}), version(today(0, 1), {kind: "dehors", from: "", hands: [outside("Thierry")]})]);
  await b.click(b.items()[1]);
  // Éteint, et non absent : d'une version à l'autre, la barre garde ses places.
  const restore = () => b.$('#bar [data-a="restore"]') as HTMLButtonElement;
  assert.ok(restore().disabled);
  assert.equal(restore().dataset.tooltip, "Le document est déjà dans cet état");
  await b.click(b.$('#bar [data-a="show"]'));
  assert.deepEqual(b.menu().map((i) => !!i.disabled), [false, true, false]);
  await b.click(b.items()[2]);
  await b.click(b.$('#bar [data-a="show"]'));
  assert.deepEqual(b.menu().map((i) => !!i.disabled), [true, false, false]);
  assert.ok(!restore().disabled);
});

test("au clavier, on traverse les versions sans les ouvrir toutes", async (t) => {
  t.mock.timers.enable({apis: ["setTimeout"]});
  const rows = [version(today(0, 9), {current: true}), version(today(0, 7)), version(today(0, 5))];
  const b = await bench(t, rows);
  (globalThis.window as unknown as {setTimeout: unknown}).setTimeout = setTimeout;
  b.asked();
  b.items()[0].focus();
  for (let i = 0; i < 3; i++) await b.press("ArrowDown");
  assert.deepEqual(b.asked(), [], "rien n'est ouvert en passant");
  assert.equal(b.doc.activeElement, b.items()[3]);
  t.mock.timers.tick(100);
  await settle();
  assert.deepEqual(b.asked(), [`montre ${rows[2].rev} changes`]);
  await b.press("ArrowDown");
  await b.press("Home");
  assert.equal(b.doc.activeElement, b.items()[0]);
  assert.deepEqual(b.asked(), ["quitte"]);
  assert.equal(b.$("#bar").hidden, true);
});

test("une réponse en retard ne remplace pas ce qu'on regarde", async (t) => {
  const waiting: ((show: DocxShow | null) => void)[] = [];
  const rows = [version(today(0, 9), {current: true}), version(today(0, 7), {hands: [agent("Claude")]}), version(today(0, 5))];
  const b = await bench(t, rows, {show: () => new Promise((ok) => { waiting.push(ok); })});
  await b.click(b.items()[2]);
  assert.equal(b.words(b.$("#bar .cnt")), "…");
  assert.ok(b.$<HTMLButtonElement>('#bar [data-a="next"]').disabled);
  await b.click(b.items()[3]);
  waiting[1]("whole");
  await settle();
  waiting[0]("changes");
  await settle();
  assert.equal(b.words(b.$("#bar .qui")), "Toi, 1 retouche");
  assert.equal(b.words(b.$('#bar [data-a="show"]')), "Tel quel");
});

test("une version qui ne s'ouvre pas le dit, et le document revient", async (t) => {
  const b = await bench(t, [version(today(0, 9), {current: true}), version(today(0, 7))], {show: async () => { throw new Error("état abîmé"); }});
  b.asked();
  await b.click(b.items()[2]);
  assert.deepEqual(b.asked(), ["dit Cette version ne s’ouvre pas : état abîmé", "quitte"]);
  assert.equal(b.$("#bar").hidden, true);
});

test("les retouches d'une version s'ouvrent une à une, et se replient", async (t) => {
  const v = version(today(0, 9), {hands: [{source: "panneau", author: ""}, agent("Claude")], steps: 2, current: true});
  const b = await bench(t, [v]);
  b.steps.set(v.rev, [{rev: v.rev, at: v.at, kind: "pas", source: "agent", author: "Claude", label: "retouche", text: "480"},
    {rev: "s1", at: today(0, 8), kind: "pas", source: "panneau", label: "retouche", text: "more <than>", gone: true}]);
  b.asked();
  b.items()[1].focus();
  await b.press("ArrowRight");
  assert.deepEqual(b.asked(), [`retouches ${v.rev}`]);
  assert.deepEqual(b.lines().slice(2), ["Toi et Claude | 00 h 09 | 1 retouche", "· 00 h 09 | « 480 »", "· 00 h 08 | « more <than> »"]);
  assert.equal(b.items()[1].getAttribute("aria-expanded"), "true");
  assert.equal(b.doc.activeElement, b.items()[1], "le clavier reste sur la version");
  assert.deepEqual(b.items().slice(2).map((el) => el.style.getPropertyValue("--who")), ["violet", "brun"]);
  assert.ok(b.items()[3].querySelector("s"), "ce qui est retiré est barré");
  await b.click(b.items()[3]);
  assert.deepEqual(b.asked(), ["montre s1 changes seule"]);
  assert.equal(b.words(b.$("#bar .qui")), "Toi, « more <than> »");
  // Repliée : sa version reste marquée, et c'est toujours la retouche qu'on nomme.
  await b.click(b.items()[1].querySelector(".ver-c")!);
  assert.deepEqual(b.lines(), ["Maintenant", "— Aujourd’hui", "> Toi et Claude | 00 h 09 | 1 retouche"]);
  await b.click(b.$('#panel [data-a="name"]'));
  const input = b.$<HTMLInputElement>(".ver-n");
  input.value = "Avant Claude";
  input.focus();
  await b.press("Enter");
  assert.deepEqual(b.asked(), ["nomme s1 « Avant Claude »", "liste 200"]);
});

test("nommer : le document tel qu'il est, une version, et retirer un nom", async (t) => {
  const rows = [version(today(0, 9), {current: true}), version(today(0, 7), {name: "Envoyée"})];
  const b = await bench(t, rows);
  b.asked();
  const type = async (value: string, key: string) => { b.$<HTMLInputElement>(".ver-n").value = value; await b.press(key); };
  await b.click(b.$('#panel [data-a="name"]'));
  assert.equal(b.doc.activeElement, b.$(".now .ver-n"), "le champ est dans la rangée, prêt à écrire");
  await type("  Avant   le dépôt ", "Enter");
  assert.deepEqual(b.asked(), ["nomme maintenant « Avant le dépôt »", "liste 200"]);
  // Double-clic sur le titre : le nom se retouche sur place.
  await b.twice(b.items()[2].querySelector(".ver-t")!);
  assert.equal(b.$<HTMLInputElement>(".ver-n").value, "Envoyée");
  await type("Autre", "Escape");
  assert.deepEqual(b.asked(), [], "Échap garde le nom d'avant");
  assert.equal(b.$(".ver-n"), null);
  assert.equal(b.doc.activeElement, b.items()[2]);
  await b.twice(b.items()[2].querySelector(".ver-t")!);
  await type("Envoyée", "Enter");
  assert.deepEqual(b.asked(), [], "le même nom n'écrit rien");
  await b.twice(b.items()[2].querySelector(".ver-t")!);
  await type("", "Enter");
  assert.deepEqual(b.asked(), [`nomme ${rows[1].rev} « »`.replace("« »", "«  »"), "liste 200"]);
  // Cliquer ailleurs garde ce qui est écrit.
  await b.click(b.$('#panel [data-a="name"]'));
  b.$<HTMLInputElement>(".ver-n").value = "Gardé";
  b.$("#page").focus();
  await settle();
  assert.deepEqual(b.asked(), ["nomme maintenant « Gardé »", "liste 200"]);
});

test("la liste se rafraîchit sans rien déranger : rangées, clavier, saisie, choix", async (t) => {
  const old = version(today(0, 5), {counts: {retouche: 4}});
  const b = await bench(t, [version(today(0, 9), {current: true}), old]);
  await b.click(b.items()[2]);
  b.items()[2].focus();
  const row = b.items()[2];
  b.list.rows = [version(today(0, 12), {current: true}), ...b.list.rows.map((v) => ({...v, current: false}))];
  b.list.revision = "d2";
  b.asked();
  b.panel.saved("d1");
  await settle();
  assert.deepEqual(b.asked(), [], "même révision : rien à relire");
  b.panel.saved("d2");
  await settle();
  assert.deepEqual(b.asked(), ["liste 200"]);
  assert.equal(b.items().length, 4);
  assert.equal(b.items()[3], row, "la rangée est la même, pas une copie");
  assert.equal(b.doc.activeElement, row);
  assert.ok(row.classList.contains("sel"));
  // Pendant qu'on nomme, la liste attend.
  await b.click(b.$('#panel [data-a="name"]'));
  b.$<HTMLInputElement>(".ver-n").value = "En cours";
  b.panel.saved("d3");
  await settle();
  assert.equal(b.$<HTMLInputElement>(".ver-n").value, "En cours");
});

test("nommer une retouche coupe la version : on regarde toujours la même", async (t) => {
  const v = version(today(0, 9), {steps: 3, current: true, counts: {retouche: 3}});
  const mid = {rev: "s1", at: today(0, 8), kind: "pas", label: "retouche", text: "milieu"};
  const b = await bench(t, [v]);
  b.steps.set(v.rev, [{rev: v.rev, at: v.at, kind: "pas", text: "fin"}, mid, {rev: "s0", at: today(0, 7), kind: "pas", text: "début"}]);
  await b.click(b.items()[1].querySelector(".ver-c")!);
  await b.click(b.items()[3]);
  b.list.rows = [{...v, start: today(0, 9), from: "s1", counts: {retouche: 1}, steps: 0}, version(mid.at, {rev: "s1", start: v.start, from: v.from, name: "Milieu", counts: {retouche: 2}, steps: 2})];
  b.steps.set("s1", [mid, {rev: "s0", at: today(0, 7), kind: "pas", text: "début"}]);
  await b.click(b.$('#panel [data-a="name"]'));
  b.$<HTMLInputElement>(".ver-n").value = "Milieu";
  await b.press("Enter");
  assert.equal(b.lines().filter((l) => l.startsWith("> ")).length, 1);
  assert.equal(b.words(b.$("#bar h1")), "Milieu");
});

test("les versions plus anciennes viennent à la demande", async (t) => {
  const b = await bench(t, [version(today(0, 9), {current: true})]);
  b.list.more = 12;
  b.list.revision = "d2";
  b.panel.saved("d2");
  await settle();
  b.asked();
  assert.equal(b.words(b.$(".ver-end")), "12 versions plus anciennes");
  const button = b.$('[data-a="more"]');
  b.panel.saved("d3");
  await settle();
  assert.deepEqual(b.asked(), ["liste 200"]);
  assert.equal(b.$('[data-a="more"]'), button, "le même bouton : refait pendant l'appui, il perdrait le clic");
  b.list.more = 0;
  await b.click(b.$('[data-a="more"]'));
  assert.deepEqual(b.asked(), ["liste 400"]);
  assert.match(b.words(b.$(".ver-end")), /^Les versions s’ajoutent ici/, "une seule version : on dit comment elles viennent");
});

test("Échap ferme une chose à la fois", async (t) => {
  const b = await bench(t, [version(today(0, 9), {current: true}), version(today(0, 5))]);
  await b.click(b.items()[2]);
  b.items()[2].focus();
  b.asked();
  assert.ok(b.panel.escape());
  assert.deepEqual(b.asked(), ["quitte, revient"]);
  assert.equal(b.doc.activeElement, b.items()[0], "le clavier reste dans la liste, sur « Maintenant »");
  assert.ok(b.panel.escape());
  assert.deepEqual(b.asked(), ["ferme"]);
  // Le clavier dans la page : Échap ne regarde pas le panneau, sauf si une version est ouverte.
  b.$("#page").focus();
  assert.ok(!b.panel.escape());
  await b.click(b.items()[2]);
  b.$("#page").focus();
  b.asked();
  assert.ok(b.panel.escape());
  assert.deepEqual(b.asked(), ["quitte, écrit"]);
});

test("la liste qui ne se lit pas le dit, et garde ce qu'elle avait", async (t) => {
  let down = false;
  const rows = [version(today(0, 9), {current: true}), version(today(0, 5))];
  const b = await bench(t, rows, {list: async () => { if (down) throw new Error("plus de réponse"); return {rows, more: 0, revision: "d1"}; }});
  down = true;
  b.panel.saved("d2");
  await settle();
  assert.equal(b.items().length, 3);
  assert.equal(b.words(b.$(".ver-end")), "Les versions ne se lisent pas : plus de réponse");
});

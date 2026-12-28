// Tests purs du reducer harnais (plan 025, step 8) — aucune dépendance DOM :
// on vérifie la structure des listes produites, les invariants turn-scoped et
// LA propriété centrale du plan : replay (materialize) == live (reduce).
import { beforeEach, describe, expect, it } from "vitest";
import type { AgentEvent } from "./ws";
import {
  collerPensee,
  motCoupeEntre,
  eventIdentity,
  threadIsSettled,
  reconcileWorkingSince,
  materializeHarnessHistory,
  mergeHarnessHistory,
  reduceHarnessEvent,
} from "./harnessEvents";
import { FIXED_TS, events, makeMeta, resetFixtureSeq } from "../test/fixtures";

beforeEach(() => resetFixtureSeq());

/** Rejoue une séquence "live", événement par événement. */
function runLive(seq: AgentEvent[], initial: AgentEvent[] = []): AgentEvent[] {
  let out = initial;
  for (const ev of seq) out = reduceHarnessEvent(out, ev);
  return out;
}

const kinds = (list: AgentEvent[]) => list.map((e) => e.kind);
const meta = makeMeta;

describe("reduceHarnessEvent — branches", () => {
  it("user : append, puis l'ack sidecar (même messageId) adopte la meta sans dupliquer ni perdre l'affichage local", () => {
    const optimistic: AgentEvent = {
      kind: "user",
      text: "Analyse ceci.",
      ts: FIXED_TS,
      images: [{ name: "capture.png", src: "data:image/png;base64,xyz" }],
      meta: { provisional: true, messageId: "m-1" },
    };
    const one = reduceHarnessEvent([], optimistic);
    expect(one).toHaveLength(1);

    const ack: AgentEvent = {
      kind: "user",
      text: "Analyse ceci.",
      meta: meta({ eventId: "e-user-1", messageId: "m-1", sequence: 1 }),
    };
    const two = reduceHarnessEvent(one, ack);
    expect(two).toHaveLength(1);
    expect(two[0].meta).toEqual(ack.meta);
    // l'aperçu local survit à l'adoption de la meta autoritaire
    expect((two[0] as Extract<AgentEvent, { kind: "user" }>).images).toEqual(optimistic.images);
    // un user d'un AUTRE messageId reste une nouvelle bulle
    const three = reduceHarnessEvent(two, {
      kind: "user", text: "Autre question.",
      meta: meta({ eventId: "e-user-2", messageId: "m-2", sequence: 4 }),
    });
    expect(three).toHaveLength(2);
  });

  it("un message resté en attente passe dans le tour qui le prend, en direct comme au rejeu", () => {
    const m = (turnId: string, sequence: number, extra = {}) =>
      meta({ eventId: `${turnId}-${sequence}`, turnId, sequence, ...extra });
    const serveur: AgentEvent[] = [
      { kind: "user", text: "un", meta: m("t1", 1, { messageId: "m-1" }) },
      { kind: "delta", text: "réponse ", meta: m("t1", 2, { durable: false }) },
      { kind: "user", text: "deux", meta: m("t1", 3, { messageId: "m-2" }) },
      { kind: "text", text: "réponse au premier", meta: m("t1", 4) },
      { kind: "done", ok: true, result: "", meta: m("t1", 5) } as AgentEvent,
      { kind: "user", text: "deux", meta: m("t2", 6, { messageId: "m-2" }) },
      { kind: "text", text: "réponse au second", meta: m("t2", 7) },
    ];
    // La bulle posée au moment de l'envoi, avec l'image que le serveur n'a pas.
    const locale: AgentEvent = {
      kind: "user", text: "deux", ts: FIXED_TS, images: [{ name: "vue.png", src: "data:image/png;base64,xyz" }],
      meta: { provisional: true, messageId: "m-2" },
    };
    const direct = runLive([...serveur.slice(0, 2), locale, ...serveur.slice(2)]);
    const textes = (list: AgentEvent[]) => list.filter((e) => "text" in e).map((e) => (e as { text: string }).text);
    expect(textes(direct)).toEqual(["un", "réponse au premier", "deux", "réponse au second"]);
    expect(direct.find((e) => e.kind === "user" && e.text === "deux")).toMatchObject({
      images: [{ name: "vue.png", src: "data:image/png;base64,xyz" }], meta: { turnId: "t2" },
    });
    expect(textes(materializeHarnessHistory(serveur))).toEqual(textes(direct));
    // Pris en route, il reste là où l'agent l'a lu.
    expect(textes(runLive([...serveur.slice(0, 2), locale, ...serveur.slice(2, 4)])))
      .toEqual(["un", "réponse au premier", "deux"]);
    // Relu après une coupure : la bulle locale n'efface pas la place du serveur.
    const apres = reduceHarnessEvent(materializeHarnessHistory(serveur.slice(5)), locale);
    expect(apres[0]).toMatchObject({ images: [{ name: "vue.png", src: "data:image/png;base64,xyz" }], meta: { turnId: "t2" } });
  });

  it("thinking_delta accumule puis thinking final remplace le bloc live", () => {
    const out = runLive([
      { kind: "thinking_delta", text: "je ", meta: meta({ eventId: "t1", sequence: 1 }) },
      { kind: "thinking_delta", text: "réfléchis", meta: meta({ eventId: "t2", sequence: 2 }) },
    ]);
    expect(kinds(out)).toEqual(["thinking_live"]);
    expect((out[0] as Extract<AgentEvent, { kind: "thinking_live" }>).text).toBe("je réfléchis");

    const done = reduceHarnessEvent(out, {
      kind: "thinking", text: "je réfléchis mieux", meta: meta({ eventId: "t3", sequence: 3 }),
    });
    expect(kinds(done)).toEqual(["thinking"]);
    expect((done[0] as Extract<AgentEvent, { kind: "thinking" }>).text).toBe("je réfléchis mieux");
  });

  it("thinking_progress garde un seul signal adjacent par phase", () => {
    const progress = (eventId: string, sequence: number, count: number): AgentEvent => ({
      kind: "thinking_progress",
      count,
      meta: meta({ eventId, sequence, durable: false }),
    });
    const out = runLive([
      events.user(),
      progress("p1", 1, 1),
      progress("p2", 2, 2),
      { ...events.tool({ id: "read" }), meta: meta({ eventId: "tool", sequence: 3, itemId: "read" }) },
      progress("p3", 4, 3),
      progress("p4", 5, 4),
      events.text(),
    ]);

    expect(kinds(out)).toEqual(["user", "thinking_progress", "tool_update", "thinking_progress", "text"]);
    expect((out[1] as Extract<AgentEvent, { kind: "thinking_progress" }>).count).toBe(2);
    expect((out[3] as Extract<AgentEvent, { kind: "thinking_progress" }>).count).toBe(4);
    expect(out.filter((event) => event.kind === "thinking_progress")).toHaveLength(2);
  });

  it("le terminal retire les signaux de progression et ne laisse pas de réflexion live", () => {
    const out = runLive([
      { ...events.user(), meta: meta({ eventId: "u", sequence: 1 }) },
      { kind: "thinking_progress", count: 2, meta: meta({ eventId: "p", sequence: 2, durable: false }) },
      { kind: "thinking_delta", text: "", meta: meta({ eventId: "p2", sequence: 3, durable: false }) },
      { ...events.done(), meta: meta({ eventId: "d", sequence: 4 }) },
    ]);

    expect(out.some((event) => event.kind === "thinking_progress" || event.kind === "thinking_live")).toBe(false);
    expect(kinds(out)).toEqual(["user", "done"]);
  });

  it("ignore une progression livrée en retard après le terminal du même tour", () => {
    const terminal = runLive([
      { ...events.user(), meta: meta({ eventId: "u", sequence: 1 }) },
      { kind: "thinking_progress", count: 1, meta: meta({ eventId: "p", sequence: 2, durable: false }) },
      { ...events.done(), meta: meta({ eventId: "d", sequence: 3 }) },
    ]);
    const late = reduceHarnessEvent(terminal, {
      kind: "thinking_progress",
      count: 2,
      meta: meta({ eventId: "late-p", sequence: 2, durable: false }),
    });

    expect(late).toBe(terminal);
    expect(late.some((event) => event.kind === "thinking_progress")).toBe(false);
  });

  it("delta crée puis accumule la bulle streaming ; stream_set remplace son texte ; text la finalise", () => {
    let out = runLive([
      { kind: "delta", text: "Bon", meta: meta({ eventId: "d1", sequence: 1 }) },
      { kind: "delta", text: "jour", meta: meta({ eventId: "d2", sequence: 2 }) },
    ]);
    expect(kinds(out)).toEqual(["streaming"]);
    expect((out[0] as Extract<AgentEvent, { kind: "streaming" }>).text).toBe("Bonjour");

    out = reduceHarnessEvent(out, {
      kind: "stream_set", text: "Bonsoir", meta: meta({ eventId: "d3", sequence: 3 }),
    });
    expect((out[0] as Extract<AgentEvent, { kind: "streaming" }>).text).toBe("Bonsoir");

    out = reduceHarnessEvent(out, {
      kind: "text", text: "Bonsoir, Thierry.", ts: FIXED_TS + 500,
      meta: meta({ eventId: "d4", sequence: 4 }),
    });
    expect(kinds(out)).toEqual(["text"]);
  });

  it("text remplace SA bulle streaming même si des events outils se sont intercalés", () => {
    const out = runLive([
      { kind: "delta", text: "Je regarde", meta: meta({ eventId: "s1", sequence: 1 }) },
      { ...events.tool({ id: "call-1" }), meta: meta({ eventId: "s2", sequence: 2, itemId: "call-1" }) },
      { kind: "text", text: "Je regarde les données.", meta: meta({ eventId: "s3", sequence: 3 }) },
    ]);
    expect(kinds(out)).toEqual(["text", "tool_update"]);
  });

  it("tool_update : remplacement en place par (turnId, itemId)", () => {
    const first = { ...events.tool({ id: "call-1", output: "en cours", status: "running" }), meta: meta({ eventId: "u1", sequence: 1, itemId: "call-1" }) };
    const second = { ...events.tool({ id: "call-1", output: "fini", status: "completed" }), meta: meta({ eventId: "u2", sequence: 2, itemId: "call-1" }) };
    const out = runLive([first, second]);
    expect(out).toHaveLength(1);
    expect((out[0] as Extract<AgentEvent, { kind: "tool_update" }>).output).toBe("fini");
  });

  it("tool_update : le chrono d'une commande part de son premier signe, en direct comme à la réouverture", () => {
    const etat = (sequence: number, ts: number) => ({ kind: "tool_update", id: "c", name: "Bash", output: `ligne ${sequence}`, status: "running",
      meta: { ...meta({ eventId: `c${sequence}`, sequence, itemId: "c" }), ts } }) as AgentEvent;
    const debut = (list: AgentEvent[]) => (list[0] as Extract<AgentEvent, { kind: "tool_update" }>).startedAt;
    const vivant = runLive([etat(1, 1_000), etat(2, 31_000)]);
    expect(debut(vivant)).toBe(1_000);
    // L'historique relu ne garde que le dernier état, et l'heure du premier.
    expect(debut(runLive([{ ...etat(2, 31_000), startedAt: 1_000 } as AgentEvent, etat(3, 61_000)]))).toBe(1_000);
  });

  it("activity : remplacement par id ; interaction : remplacement par requestId ; todos : remplace le dernier", () => {
    const out = runLive([
      { kind: "activity", id: "a1", title: "Recherche", status: "running", ts: FIXED_TS },
      { kind: "activity", id: "a1", title: "Recherche", status: "completed", ts: FIXED_TS + 1 },
      { kind: "interaction", requestId: "r1", interactionType: "approval", title: "OK ?", state: "pending", ts: FIXED_TS + 2 },
      { kind: "interaction", requestId: "r1", interactionType: "approval", title: "OK ?", state: "answered", answerSummary: "oui", ts: FIXED_TS + 3 },
      { kind: "todos", items: [{ text: "lire", completed: false }], ts: FIXED_TS + 4 },
      { kind: "todos", items: [{ text: "lire", completed: true }], ts: FIXED_TS + 5 },
    ]);
    expect(kinds(out)).toEqual(["activity", "interaction", "todos"]);
    expect((out[0] as Extract<AgentEvent, { kind: "activity" }>).status).toBe("completed");
    expect((out[1] as Extract<AgentEvent, { kind: "interaction" }>).state).toBe("answered");
    expect((out[2] as Extract<AgentEvent, { kind: "todos" }>).items[0].completed).toBe(true);
  });

  it("goal : singleton — les updates par tour remplacent la carte, un texte intercalé ne casse pas le remplacement", () => {
    const g = (over: Partial<NonNullable<Extract<AgentEvent, { kind: "goal" }>["goal"]>>, ts: number): AgentEvent => ({
      kind: "goal",
      goal: { objective: "vérifier NAS", status: "active", tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0, ...over },
      ts,
    });
    const out = runLive([
      g({}, FIXED_TS),
      { kind: "text", text: "je poursuis", ts: FIXED_TS + 1 },
      g({ tokensUsed: 4200, timeUsedSeconds: 61 }, FIXED_TS + 2),
      g({ status: "paused", tokensUsed: 4200, timeUsedSeconds: 61 }, FIXED_TS + 3),
    ]);
    expect(kinds(out)).toEqual(["goal", "text"]);
    const goal = (out[0] as Extract<AgentEvent, { kind: "goal" }>).goal;
    expect(goal?.status).toBe("paused");
    expect(goal?.timeUsedSeconds).toBe(61);
  });

  it("goal canonique : remplace dans le même tour mais s'ajoute au début d'un nouveau tour", () => {
    const g = (turnId: string, eventId: string, sequence: number, tokensUsed: number): AgentEvent => ({
      kind: "goal",
      goal: {
        objective: "vérifier le fil",
        status: "active",
        tokenBudget: null,
        tokensUsed,
        timeUsedSeconds: sequence,
      },
      meta: meta({ eventId, turnId, sequence }),
    });
    const out = runLive([
      g("turn-1", "goal-1a", 1, 0),
      g("turn-1", "goal-1b", 2, 100),
      { kind: "text", text: "Réponse terminée", meta: meta({ eventId: "answer-1", turnId: "turn-1", sequence: 3 }) },
      { ...events.done(), meta: meta({ eventId: "done-1", turnId: "turn-1", sequence: 4 }) },
      { kind: "user", text: "", pastes: [{ name: "Texte collé", lines: 25 }], meta: meta({ eventId: "user-2", turnId: "turn-2", sequence: 5 }) },
      g("turn-2", "goal-2", 6, 0),
    ]);

    const goals = out.filter((event): event is Extract<AgentEvent, { kind: "goal" }> => event.kind === "goal");
    expect(goals).toHaveLength(2);
    expect(goals.map((event) => event.meta && "turnId" in event.meta ? event.meta.turnId : null))
      .toEqual(["turn-1", "turn-2"]);
    expect(goals[0].goal?.tokensUsed).toBe(100);
  });

  it("done fige une bulle streaming non vide en text (ts de la bulle conservé) ; une bulle vide disparaît", () => {
    const frozen = runLive([
      { kind: "delta", text: "réponse partielle", ts: FIXED_TS + 100 },
      events.done(),
    ]);
    expect(kinds(frozen)).toEqual(["text", "done"]);
    expect((frozen[0] as Extract<AgentEvent, { kind: "text" }>).ts).toBe(FIXED_TS + 100);

    const empty = runLive([
      { kind: "delta", text: "   ", ts: FIXED_TS + 100 },
      events.done(),
    ]);
    expect(kinds(empty)).toEqual(["done"]);
  });

  it("started/heartbeat/usage : no-op strict (même référence)", () => {
    const list = runLive([events.user()]);
    expect(reduceHarnessEvent(list, events.started())).toBe(list);
    expect(reduceHarnessEvent(list, events.heartbeat())).toBe(list);
    expect(reduceHarnessEvent(list, events.usage())).toBe(list);
  });

  it("tool/edit/goal : simple ajout en fin de fil", () => {
    const out = runLive([
      { kind: "tool", name: "Read" },
      { kind: "edit", files: [{ path: "a.py", add: 3, del: 1 }], ts: FIXED_TS + 1 },
      { kind: "goal", goal: { objective: "finir", status: "active", tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0 }, ts: FIXED_TS + 2 },
    ]);
    expect(kinds(out)).toEqual(["tool", "edit", "goal"]);
  });

  it("normalise un ancien edit dont files est une liste de chemins", () => {
    const legacy = {
      kind: "edit",
      files: ["src/App.tsx", null, { path: "src/lib/ws.ts", add: 2 }],
      ts: FIXED_TS,
    } as unknown as AgentEvent;
    const out = reduceHarnessEvent([], legacy);
    expect(out[0]).toMatchObject({
      kind: "edit",
      files: [
        { path: "src/App.tsx", add: null, del: null },
        { path: "src/lib/ws.ts", add: 2, del: null },
      ],
    });
  });
});

describe("invariants plan 025 — identités et turns", () => {
  it("collision itemId inter-turn : deux tool_update de même id dans deux turns restent deux items", () => {
    const out = runLive([
      { ...events.tool({ id: "call-1", detail: "premier" }), meta: meta({ eventId: "c1", turnId: "turn-1", itemId: "call-1", sequence: 1 }) },
      { ...events.tool({ id: "call-1", detail: "second" }), meta: meta({ eventId: "c2", turnId: "turn-2", itemId: "call-1", sequence: 5 }) },
    ]);
    expect(out).toHaveLength(2);
    expect(out.map((e) => (e as Extract<AgentEvent, { kind: "tool_update" }>).detail))
      .toEqual(["premier", "second"]);
  });

  it("duplicate WS : un meta.eventId déjà vu est ignoré (même référence), y compris pour un delta fusionné", () => {
    const done = { ...events.done(), meta: meta({ eventId: "dup-done", sequence: 3 }) };
    const list = runLive([events.user(), done]);
    expect(reduceHarnessEvent(list, done)).toBe(list);

    // la bulle streaming adopte l'eventId du dernier delta : sa re-livraison
    // (reconnexion) ne double pas le texte
    const delta: AgentEvent = { kind: "delta", text: "abc", meta: meta({ eventId: "dup-delta", sequence: 4 }) };
    const withStream = reduceHarnessEvent(list, delta);
    expect(reduceHarnessEvent(withStream, delta)).toBe(withStream);
  });

  it("streaming turn-scoped : deux turns entrelacés gardent chacun leur bulle", () => {
    const out = runLive([
      { kind: "delta", text: "A1 ", meta: meta({ eventId: "i1", turnId: "turn-1", sequence: 1 }) },
      { kind: "delta", text: "B1 ", meta: meta({ eventId: "i2", turnId: "turn-2", sequence: 2 }) },
      { kind: "delta", text: "A2", meta: meta({ eventId: "i3", turnId: "turn-1", sequence: 3 }) },
      { kind: "delta", text: "B2", meta: meta({ eventId: "i4", turnId: "turn-2", sequence: 4 }) },
    ]);
    expect(kinds(out)).toEqual(["streaming", "streaming"]);
    const texts = out.map((e) => (e as Extract<AgentEvent, { kind: "streaming" }>).text);
    expect(texts).toEqual(["A1 A2", "B1 B2"]);
  });

  it("terminal turn-scoped : done d'un autre turn ne fige pas la bulle ; sans meta, comportement global historique", () => {
    const list = runLive([
      { kind: "delta", text: "en cours", meta: meta({ eventId: "z1", turnId: "turn-1", sequence: 1 }) },
    ]);
    const other = reduceHarnessEvent(list, {
      ...events.done(), meta: meta({ eventId: "z2", turnId: "turn-2", sequence: 2 }),
    });
    expect(kinds(other)).toEqual(["streaming", "done"]);

    const legacy = reduceHarnessEvent(list, events.done());
    expect(kinds(legacy)).toEqual(["text", "done"]);
  });

  it("terminal clôt le thinking_live tardif même après le texte final", () => {
    const out = runLive([
      { kind: "delta", text: "Réponse finale", meta: meta({ eventId: "lt1", turnId: "turn-1", sequence: 1 }) },
      { kind: "text", text: "Réponse finale", meta: meta({ eventId: "lt2", turnId: "turn-1", sequence: 2 }) },
      { kind: "thinking_delta", text: "dernier fragment", meta: meta({ eventId: "lt3", turnId: "turn-1", sequence: 3 }) },
      { ...events.done(), meta: meta({ eventId: "lt4", turnId: "turn-1", sequence: 4 }) },
    ]);

    expect(kinds(out)).toEqual(["text", "thinking", "done"]);
    expect(out.some((event) => event.kind === "thinking_live")).toBe(false);
    expect((out[1] as Extract<AgentEvent, { kind: "thinking" }>).text).toBe("dernier fragment");
  });

  it("terminal ne clôt pas le thinking_live d'un autre turn", () => {
    const list = runLive([
      { kind: "thinking_delta", text: "turn 1 actif", meta: meta({ eventId: "ot1", turnId: "turn-1", sequence: 1 }) },
    ]);
    const out = reduceHarnessEvent(list, {
      ...events.done(), meta: meta({ eventId: "ot2", turnId: "turn-2", sequence: 2 }),
    });

    expect(kinds(out)).toEqual(["thinking_live", "done"]);
  });

  it("thinking final turn-scoped : ne remplace pas le thinking_live d'un autre turn", () => {
    const list = runLive([
      { kind: "thinking_delta", text: "turn 1…", meta: meta({ eventId: "y1", turnId: "turn-1", sequence: 1 }) },
    ]);
    const out = reduceHarnessEvent(list, {
      kind: "thinking", text: "conclusion turn 2", meta: meta({ eventId: "y2", turnId: "turn-2", sequence: 2 }),
    });
    expect(kinds(out)).toEqual(["thinking_live", "thinking"]);
  });

  it("out-of-order toléré : un tool_update livré après le done de son turn reste appliqué sans crash", () => {
    const out = runLive([
      { ...events.tool({ id: "call-1", output: "v1" }), meta: meta({ eventId: "o1", itemId: "call-1", sequence: 2 }) },
      { ...events.done(), meta: meta({ eventId: "o2", sequence: 4 }) },
      { ...events.tool({ id: "call-1", output: "v2" }), meta: meta({ eventId: "o3", itemId: "call-1", sequence: 3 }) },
    ]);
    expect(kinds(out)).toEqual(["tool_update", "done"]);
    expect((out[0] as Extract<AgentEvent, { kind: "tool_update" }>).output).toBe("v2");
  });

  it("interruption partielle : error fige la bulle streaming en texte définitif", () => {
    const out = runLive([
      { kind: "delta", text: "réponse coup", meta: meta({ eventId: "x1", sequence: 1 }) },
      { kind: "error", message: "interrompu", meta: meta({ eventId: "x2", sequence: 2 }) },
    ]);
    expect(kinds(out)).toEqual(["text", "error"]);
    expect((out[0] as Extract<AgentEvent, { kind: "text" }>).text).toBe("réponse coup");
  });
});

describe("materializeHarnessHistory — replay = live", () => {
  it("parité : 12 événements joués en live == materialize du même tableau", () => {
    const m = (eventId: string, sequence: number, itemId?: string) =>
      meta({ eventId, sequence, ...(itemId ? { itemId } : {}) });
    const seq: AgentEvent[] = [
      { kind: "user", text: "Question ?", ts: FIXED_TS, meta: m("p1", 1) },
      { kind: "thinking_delta", text: "je ", meta: m("p2", 2) },
      { kind: "thinking_delta", text: "lis", meta: m("p3", 3) },
      { kind: "thinking", text: "je lis le fichier", meta: m("p4", 4) },
      { kind: "delta", text: "Voici ", meta: m("p5", 5) },
      { ...events.tool({ id: "call-1" }), meta: m("p6", 6, "call-1") },
      { kind: "delta", text: "l'analyse", meta: m("p7", 7) },
      { kind: "text", text: "Voici l'analyse complète.", meta: m("p8", 8) },
      { kind: "todos", items: [{ text: "vérifier", completed: false }], meta: m("p9", 9) },
      { kind: "interaction", requestId: "r1", interactionType: "approval", title: "Écrire ?", state: "pending", meta: m("p10", 10) },
      { kind: "interaction", requestId: "r1", interactionType: "approval", title: "Écrire ?", state: "answered", answerSummary: "oui", meta: m("p11", 11) },
      { ...events.done(), meta: m("p12", 12) },
    ];
    const live = runLive(seq);
    const replay = materializeHarnessHistory(seq);
    expect(replay).toEqual(live);
    expect(kinds(live)).toEqual(["user", "thinking", "text", "tool_update", "todos", "interaction", "done"]);
  });

  it("assainit les bulles streaming orphelines : non vide → text, vide → retirée", () => {
    const out = materializeHarnessHistory([
      events.user(),
      { kind: "streaming", text: "réponse orpheline", ts: FIXED_TS + 100 },
      { kind: "streaming", text: "   ", ts: FIXED_TS + 200 },
    ]);
    expect(kinds(out)).toEqual(["user", "text"]);
    expect((out[1] as Extract<AgentEvent, { kind: "text" }>).text).toBe("réponse orpheline");
  });

  it("masque l'instruction galerie interne dans les anciens messages rechargés", () => {
    const out = materializeHarnessHistory([{
      kind: "user",
      text: [
        "Citation de la conversation :\n> extrait",
        "",
        "mais vulgarise je ne comprends pas",
        "",
        "<atelier-gallery-integration>",
        "instruction interne qui ne doit jamais être affichée",
        "</atelier-gallery-integration>",
      ].join("\n"),
    }]);

    expect(out).toHaveLength(1);
    expect((out[0] as Extract<AgentEvent, { kind: "user" }>).text).toBe(
      "Citation de la conversation :\n> extrait\n\nmais vulgarise je ne comprends pas",
    );
  });

  it("conserve au rejeu un message sans texte qui contient un collage archivé", () => {
    const pasted: AgentEvent = {
      kind: "user",
      text: "",
      pastes: [{ name: "Texte collé", lines: 25 }],
      meta: meta({ eventId: "pasted-user", turnId: "turn-pasted", sequence: 1 }),
    };
    const out = materializeHarnessHistory([pasted]);

    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      kind: "user",
      text: "",
      pastes: [{ name: "Texte collé", lines: 25 }],
    });
  });

  it("conserve au rejeu un message fait d'une seule image, d'aujourd'hui ou d'avant", () => {
    const images = [{ name: "Image collée", path: "/app/pasted/coller-1.png" }];
    const out = materializeHarnessHistory([
      { kind: "user", text: "", images, meta: meta({ eventId: "u1", turnId: "t1", sequence: 1 }) },
      { kind: "user", text: "", imagePaths: ["/tmp/photo.jpg"], meta: meta({ eventId: "u2", turnId: "t2", sequence: 2 }) },
      { kind: "user", text: " ", meta: meta({ eventId: "u3", turnId: "t3", sequence: 3 }) },
    ]);
    expect(out).toMatchObject([{ kind: "user", images }, { kind: "user", imagePaths: ["/tmp/photo.jpg"] }]);
  });

  it("ancien history sans metadata : pas de crash, identités synthétiques stables et distinctes", () => {
    const legacy: AgentEvent[] = [
      { kind: "user", text: "Vieille question" },
      { kind: "text", text: "Vieille réponse" },
      { kind: "text", text: "Autre réponse" },
      events.done(),
    ];
    const out = materializeHarnessHistory(legacy);
    expect(kinds(out)).toEqual(["user", "text", "text", "done"]);
    for (const ev of legacy) {
      expect(eventIdentity(ev)).toBe(eventIdentity({ ...ev })); // stable par valeur
      expect(eventIdentity(ev)).toMatch(/^legacy:/); // jamais un index
    }
    expect(new Set(legacy.map(eventIdentity)).size).toBe(legacy.length);
  });
});

describe("eventIdentity", () => {
  it("meta : turnId + itemId, ou turnId + eventId sans itemId", () => {
    const withItem: AgentEvent = { ...events.tool({ id: "call-1" }), meta: meta({ eventId: "e1", turnId: "turn-9", itemId: "call-1" }) };
    expect(eventIdentity(withItem)).toBe("turn-9:call-1");
    const noItem: AgentEvent = { kind: "text", text: "fin", meta: meta({ eventId: "e2", turnId: "turn-9", sequence: 2 }) };
    expect(eventIdentity(noItem)).toBe("turn-9:e2");
  });
});

describe("mergeHarnessHistory — history tardif", () => {
  it("fil vide : équivaut à materialize(incoming)", () => {
    const incoming: AgentEvent[] = [
      { kind: "user", text: "Q ?", ts: FIXED_TS, meta: meta({ eventId: "h1", sequence: 1 }) },
      { kind: "text", text: "R.", meta: meta({ eventId: "h2", sequence: 2 }) },
    ];
    expect(mergeHarnessHistory([], incoming)).toEqual(materializeHarnessHistory(incoming));
  });

  it("fil peuplé + incoming sans meta : fusion no-op, même référence (fil vivant jamais écrasé)", () => {
    const current = runLive([events.user("Question initiale ?"), events.text("Réponse initiale.")]);
    const out = mergeHarnessHistory(current, [events.user("Question rechargée ?")]);
    expect(out).toBe(current);
  });

  it("fusionne par eventId/sequence AVANT les événements live plus récents, sans écraser le live", () => {
    // live : turn-2 en cours (user acké + bulle streaming)
    const current = runLive([
      { kind: "user", text: "Question 2 ?", ts: FIXED_TS + 1000, meta: meta({ eventId: "e10", turnId: "turn-2", sequence: 10 }) },
      { kind: "delta", text: "Réponse 2 en cours", meta: meta({ eventId: "e11", turnId: "turn-2", sequence: 11 }) },
    ]);
    // history tardif : tout le turn-1 + un duplicate du user live
    const incoming: AgentEvent[] = [
      { kind: "user", text: "Question 1 ?", ts: FIXED_TS, meta: meta({ eventId: "e1", turnId: "turn-1", sequence: 1 }) },
      { kind: "text", text: "Réponse 1.", ts: FIXED_TS + 2, meta: meta({ eventId: "e2", turnId: "turn-1", sequence: 2 }) },
      { ...events.done(), meta: meta({ eventId: "e3", turnId: "turn-1", sequence: 3 }) },
      { kind: "user", text: "Question 2 ?", ts: FIXED_TS + 1000, meta: meta({ eventId: "e10", turnId: "turn-2", sequence: 10 }) },
    ];
    const out = mergeHarnessHistory(current, incoming);
    expect(kinds(out)).toEqual(["user", "text", "done", "user", "streaming"]);
    // le turn-1 manquant est inséré AVANT le live, ordonné par sequence
    expect((out[0] as Extract<AgentEvent, { kind: "user" }>).text).toBe("Question 1 ?");
    // le live est conservé tel quel : bulle streaming intacte, pas de doublon e10
    expect((out[4] as Extract<AgentEvent, { kind: "streaming" }>).text).toBe("Réponse 2 en cours");
    expect(out.filter((e) => e.kind === "user")).toHaveLength(2);
    // le done historique du turn-1 n'a PAS figé la bulle streaming du turn-2
    expect(out[4].kind).toBe("streaming");
  });

  it("un événement manquant plus ancien ne remplace pas l'état live plus récent du même item", () => {
    const liveTool = { ...events.tool({ id: "call-1", output: "état final live" }), meta: meta({ eventId: "l2", itemId: "call-1", sequence: 6 }) };
    const current = runLive([liveTool]);
    const staleTool = { ...events.tool({ id: "call-1", output: "état intermédiaire" }), meta: meta({ eventId: "l1", itemId: "call-1", sequence: 5 }) };
    const out = mergeHarnessHistory(current, [staleTool]);
    expect(out).toHaveLength(1);
    expect((out[0] as Extract<AgentEvent, { kind: "tool_update" }>).output).toBe("état final live");
  });
});

describe("pensée découpée par le provider", () => {
  // Grok n'émet pas une pensée par bloc : il découpe un flux continu tous les
  // ~100 caractères, parfois en plein mot (vécu 2026-08-13). Un bloc par
  // morceau donnait des dizaines de « Réflexion » repliables, chacune ne
  // montrant qu'un fragment illisible.
  it("recolle les blocs adjacents du même tour", () => {
    const meta = (seq: number) => ({
      threadId: "t", turnId: "tour-1", eventId: `e${seq}`, sequence: seq,
      ts: 1_000 + seq, durable: true, origin: "provider", provider: "grok", schemaVersion: 1,
    });
    let list: AgentEvent[] = [];
    for (const [i, text] of ["The user wants me to read CLA", "UDE.md and summarize", " the design rules."].entries()) {
      list = reduceHarnessEvent(list, { kind: "thinking", text, ts: 1_000 + i, meta: meta(i) } as AgentEvent);
    }
    const blocs = list.filter((e) => e.kind === "thinking");
    expect(blocs).toHaveLength(1);
    expect((blocs[0] as any).text).toBe("The user wants me to read CLAUDE.md and summarize the design rules.");
  });

  // Deux régimes de découpage cohabitent (2026-08-22) : les tranches BRUTES de
  // Grok doivent se ressouder à l'identique, les résumés COMPLETS de Claude
  // méritent un saut de paragraphe — sinon « Let me follow...Let me read ».
  describe("collerPensee — lire la jointure, pas le provider", () => {
    it("ressoude un mot coupé par une tranche (Grok)", () => {
      expect(collerPensee("The user wants me to read CLA", "UDE.md")).toBe(
        "The user wants me to read CLAUDE.md",
      );
    });

    it("respecte l'espacement conservé par le flux d'origine", () => {
      // l'espace part avec la tranche suivante : rien à ajouter
      expect(collerPensee("…and summarize", " the design rules.")).toBe("…and summarize the design rules.");
      // ou reste sur la précédente : idem
      expect(collerPensee("…rules. ", "Let me")).toBe("…rules. Let me");
      // un saut de ligne du flux est un espacement comme un autre
      expect(collerPensee("…rules.", "\nLet me")).toBe("…rules.\nLet me");
    });

    it("sépare deux résumés complets, jamais soudés bord à bord (Claude)", () => {
      expect(collerPensee("Let me follow...", "Let me read the semantic layer")).toBe(
        "Let me follow...\n\nLet me read the semantic layer",
      );
      expect(collerPensee("…du flag aérosol ?", "Je cherche le décompte.")).toBe(
        "…du flag aérosol ?\n\nJe cherche le décompte.",
      );
    });

    it("un morceau vide ne fabrique pas de séparateur", () => {
      expect(collerPensee("", "seul")).toBe("seul");
      expect(collerPensee("seul", "")).toBe("seul");
    });
  });

  it("ne recolle pas deux tours différents", () => {
    const meta = (turnId: string, seq: number) => ({
      threadId: "t", turnId, eventId: `e${seq}`, sequence: seq,
      ts: 1_000 + seq, durable: true, origin: "provider", provider: "grok", schemaVersion: 1,
    });
    let list: AgentEvent[] = [];
    list = reduceHarnessEvent(list, { kind: "thinking", text: "tour un", ts: 1, meta: meta("a", 1) } as AgentEvent);
    list = reduceHarnessEvent(list, { kind: "thinking", text: "tour deux", ts: 2, meta: meta("b", 2) } as AgentEvent);
    expect(list.filter((e) => e.kind === "thinking")).toHaveLength(2);
  });
});

describe("pensée qui continue après la réponse (Grok)", () => {
  it("recolle sur le bloc du même tour au lieu de laisser un orphelin sous le texte", () => {
    const meta = (eventId: string) => ({ turnId: "t1", eventId });
    let list: AgentEvent[] = [];
    list = reduceHarnessEvent(list, { kind: "thinking", text: "je pèse le pour", meta: meta("a") } as AgentEvent);
    list = reduceHarnessEvent(list, { kind: "text", text: "Voici ma réponse.", meta: meta("b") } as AgentEvent);
    list = reduceHarnessEvent(list, { kind: "thinking", text: " et le contre", meta: meta("c") } as AgentEvent);

    const thinkings = list.filter((e) => e.kind === "thinking");
    expect(thinkings).toHaveLength(1);
    expect((thinkings[0] as { text: string }).text).toBe("je pèse le pour et le contre");
    // la réponse reste la dernière chose visible du tour
    expect(list[list.length - 1].kind).toBe("text");
  });

  it("n'aspire pas la pensée d'un autre tour", () => {
    let list: AgentEvent[] = [];
    list = reduceHarnessEvent(list, {
      kind: "thinking", text: "tour un", meta: { turnId: "t1", eventId: "a" },
    } as AgentEvent);
    list = reduceHarnessEvent(list, {
      kind: "text", text: "réponse un", meta: { turnId: "t1", eventId: "b" },
    } as AgentEvent);
    list = reduceHarnessEvent(list, {
      kind: "thinking", text: "tour deux", meta: { turnId: "t2", eventId: "c" },
    } as AgentEvent);

    const thinkings = list.filter((e) => e.kind === "thinking");
    expect(thinkings.map((e) => (e as { text: string }).text)).toEqual(["tour un", "tour deux"]);
  });
});

// Rattrapage après désynchronisation (2026-08-25). `workingSince` est un état
// à part, éteint UNIQUEMENT par un done/error reçu en direct : un tour dont le
// terminal est manqué (socket coupée, limite de transport) laissait le
// compteur tourner pour toujours, et le fil tronqué — le rouvrir ne le
// rechargeait pas, puisqu'il contenait déjà des événements. Vécu 2026-08-25 :
// journal serveur terminé par `done` (seq 1626), UI figée à 4 m 17 s.
describe("threadIsSettled", () => {
  const user: AgentEvent = { kind: "user", text: "Q", ts: 1 };
  const texte: AgentEvent = { kind: "text", text: "R", ts: 2 };

  it("un fil qui se termine par done est réglé", () => {
    expect(threadIsSettled([user, texte, { kind: "done", ok: true, result: "" }])).toBe(true);
  });

  it("un fil qui se termine par error est réglé", () => {
    expect(threadIsSettled([user, { kind: "error", message: "boum" } as AgentEvent])).toBe(true);
  });

  it("un fil qui se termine par du texte ou du streaming ne l'est pas", () => {
    expect(threadIsSettled([user, texte])).toBe(false);
    expect(threadIsSettled([user, { kind: "streaming", text: "en cours", ts: 3 }])).toBe(false);
  });

  it("les éphémères qui suivent le terminal ne rouvrent pas le tour", () => {
    // heartbeat/usage arrivent après le done sans le contredire
    const events: AgentEvent[] = [
      user, texte,
      { kind: "done", ok: true, result: "" },
      { kind: "heartbeat", elapsedMs: 10 } as AgentEvent,
    ];
    expect(threadIsSettled(events)).toBe(true);
  });

  it("la marque d'une ligne illisible après le terminal ne le fait pas oublier", () => {
    const marque: AgentEvent = { kind: "activity", id: "journal-line-9", title: "Historique Atelier incomplet", status: "failed" };
    const fini: AgentEvent[] = [user, texte, { kind: "done", ok: true, result: "", ts: 3 } as AgentEvent, marque];
    expect(threadIsSettled(fini)).toBe(true);
    expect(reconcileWorkingSince(fini, 2)).toBeNull();
    expect(reconcileWorkingSince(fini, 4)).toBe(4);
    expect(threadIsSettled([user, texte, marque])).toBe(false);
  });

  it("un fil vide n'est pas réglé — rien ne prouve qu'un tour s'est terminé", () => {
    expect(threadIsSettled([])).toBe(false);
  });
});

describe("recollage d'un mot coupé entre deux blocs de texte", () => {
  it("recolle la phrase coupée en plein mot par une carte de recherche web", () => {
    let list: AgentEvent[] = [];
    list = reduceHarnessEvent(list, { kind: "text", text: "…forme officielle de « Centre RIVE » à l'UQTR (entrée 3, À VÉ" } as AgentEvent);
    list = reduceHarnessEvent(list, { kind: "tool", id: "t1", name: "WebSearch" } as AgentEvent);
    list = reduceHarnessEvent(list, { kind: "text", text: "RIFIER). Je vérifie d'abord." } as AgentEvent);
    const textes = list.filter((e) => e.kind === "text").map((e) => (e as any).text);
    expect(textes).toEqual(["…forme officielle de « Centre RIVE » à l'UQTR (entrée 3, À VÉRIFIER). Je vérifie d'abord."]);
    expect(list.some((e) => e.kind === "tool")).toBe(true);
  });

  it("deux vrais blocs (phrase terminée) restent deux bulles", () => {
    let list: AgentEvent[] = [];
    list = reduceHarnessEvent(list, { kind: "text", text: "Je vérifie d'abord." } as AgentEvent);
    list = reduceHarnessEvent(list, { kind: "tool", id: "t1", name: "WebSearch" } as AgentEvent);
    list = reduceHarnessEvent(list, { kind: "text", text: "Voilà le résultat." } as AgentEvent);
    expect(list.filter((e) => e.kind === "text")).toHaveLength(2);
  });

  it("ne recolle jamais par-dessus un tour précédent", () => {
    let list: AgentEvent[] = [];
    list = reduceHarnessEvent(list, { kind: "text", text: "fin du tour préc" } as AgentEvent);
    list = reduceHarnessEvent(list, { kind: "done" } as AgentEvent);
    list = reduceHarnessEvent(list, { kind: "user", text: "suite" } as AgentEvent);
    list = reduceHarnessEvent(list, { kind: "text", text: "edent, sans rapport" } as AgentEvent);
    expect(list.filter((e) => e.kind === "text")).toHaveLength(2);
  });

  it("le bloc final qui remplace sa bulle streaming se recolle aussi", () => {
    let list: AgentEvent[] = [];
    list = reduceHarnessEvent(list, { kind: "text", text: "un mot cou" } as AgentEvent);
    list = reduceHarnessEvent(list, { kind: "tool", id: "t1", name: "WebSearch" } as AgentEvent);
    list = reduceHarnessEvent(list, { kind: "delta", text: "pé en" } as AgentEvent);
    list = reduceHarnessEvent(list, { kind: "text", text: "pé en deux." } as AgentEvent);
    const textes = list.filter((e) => e.kind === "text").map((e) => (e as any).text);
    expect(textes).toEqual(["un mot coupé en deux."]);
    expect(list.some((e) => e.kind === "streaming")).toBe(false);
  });
});

describe("motCoupeEntre — lecture de la jointure", () => {
  it("minuscule qui suit = mot coupé", () => expect(motCoupeEntre("un mot cou", "pé en deux")).toBe(true));
  it("majuscules des deux côtés = mot coupé", () => expect(motCoupeEntre("À VÉ", "RIFIER)")).toBe(true));
  it("phrase suivante en majuscule = deux blocs", () => expect(motCoupeEntre("Vieille réponse", "Autre réponse")).toBe(false));
  it("ponctuation ou blanc à la jointure = deux blocs", () => {
    expect(motCoupeEntre("Terminé.", "Ensuite")).toBe(false);
    expect(motCoupeEntre("Terminé ", "ensuite")).toBe(false);
  });
});


describe("reconcileWorkingSince", () => {
  const done = { kind: "done", ok: true, result: "", meta: { ...makeMeta(), ts: 2000 } } as AgentEvent;
  it("clears missed completion with a durable meta timestamp", () => {
    expect(reconcileWorkingSince([done], 1000)).toBeNull();
  });
  it("preserves a newer local send and an unfinished response", () => {
    expect(reconcileWorkingSince([done], 3000)).toBe(3000);
    expect(reconcileWorkingSince([done, { kind: "user", text: "next", ts: 4000 }], 3000)).toBe(3000);
  });
  it("does not use a late heartbeat as evidence of completion", () => {
    expect(reconcileWorkingSince([done, { kind: "heartbeat", ts: 5000 }], 3000)).toBe(3000);
  });
  it("supports legacy timestamps without inventing a completion date", () => {
    expect(reconcileWorkingSince([{ kind: "done", ok: true, result: "", ts: 2000 }], 1000)).toBeNull();
    expect(reconcileWorkingSince([{ kind: "done", ok: true, result: "" }], 1000)).toBe(1000);
    expect(reconcileWorkingSince([], 1000)).toBe(1000);
  });
});

describe("commande de fond de Claude (journaux d'avant le 2026-10-21)", () => {
  const activity = (prompt: string | null, agentPath = "general-purpose") => ({
    kind: "tool_update", id: "subagent:b1", name: "agent:activity", output: "", status: "completed", source: "claude",
    agentActivity: { tool: "activity", receiverThreadIds: ["b1"], agentThreadId: "b1", agentPath, prompt,
      description: "Compile le tableau seul", agentsStates: { b1: { status: "completed", message: null } } },
  }) as AgentEvent;

  it("n'entre pas dans le fil, live comme rejoué", () => {
    expect(reduceHarnessEvent([], activity(null))).toEqual([]);
    expect(materializeHarnessHistory([activity(null)])).toEqual([]);
  });

  it("un vrai sous-agent, avec sa consigne, reste", () => {
    expect(reduceHarnessEvent([], activity("Relis la section 2"))).toHaveLength(1);
    expect(reduceHarnessEvent([], activity(null, "Explore"))).toHaveLength(1);
  });
});

// Ce qui se replie dans une étape, et ce que sa ligne dit pendant le travail
// (« A · Une ligne par étape », Thierry 2026-12-23).
import { beforeEach, describe, expect, it } from "vitest";
import { setLanguage, t } from "../../lib/i18n";
import { resetTestState } from "../../test/render";
import type { ActivityAction } from "./groupActivityRows";
import { livePhrase, segmentStep, shownActions, type Segment } from "./stepSegments";
import { activeToolLabel } from "./toolPresentation";

type Update = Extract<ActivityAction, { kind: "tool_update" }>;
const tool = (id: string, name: string, over: Partial<Update> = {}): Update =>
  ({ kind: "tool_update", id, name, output: "", status: "completed", ...over }) as Update;
const thought = (detail: string): ActivityAction => ({ kind: "tool", name: "__thinking-step", detail });
const agent = tool("a", "Task", { agentActivity: { tool: "Task", receiverThreadIds: ["s1"], agentsStates: {} } } as Partial<Update>);
const picture = tool("i", "image_generation", { input: { paths: ["/tmp/a.png"] } });
const shape = (segments: Segment[]) => segments.map(({ kind, actions }) => `${kind}×${actions.length}`);

beforeEach(() => { resetTestState(); setLanguage("fr"); });

describe("segmentStep", () => {
  const work = [
    thought("Je cherche."), tool("1", "Read"), tool("2", "Bash"), thought("Je vérifie."),
    { ...tool("3", "Edit"), editEvent: { kind: "edit", files: [{ path: "fig.py", add: 1, del: 0 }] } } as ActivityAction,
    tool("4", "Grep"),
  ];

  it("tient tout le travail entre deux phrases sur une ligne, dans l'ordre", () => {
    const [line, ...rest] = segmentStep(work, "normal");
    expect(rest).toEqual([]);
    expect(line).toMatchObject({ kind: "line", actions: work });
    expect(shape(segmentStep(work, "resume"))).toEqual(["line×6"]);
  });

  it("laisse chaque pensée à sa place dans la vue « Réflexion »", () => {
    expect(shape(segmentStep(work, "reflexion"))).toEqual(["leaves×1", "line×2", "leaves×1", "line×2"]);
  });

  it("garde une rangée par action dans la vue « Détaillé », et sous un pli qui dit déjà les comptes", () => {
    expect(shape(segmentStep(work, "detaille"))).toEqual(["leaves×6"]);
    expect(shape(segmentStep(work, "normal", true))).toEqual(["leaves×6"]);
  });

  it("ne replie jamais un sous-agent ni une image produite", () => {
    expect(shape(segmentStep([work[1], agent, picture, work[2]], "normal"))).toEqual(["line×1", "leaves×2", "line×1"]);
    // l'image qui se prépare n'a encore rien à montrer
    expect(shape(segmentStep([work[1], tool("i", "image_generation", { status: "running" })], "normal"))).toEqual(["line×2"]);
  });

  it("garde les clés de ses lignes quand le travail avance", () => {
    const keys = (count: number) => segmentStep([...work, agent, work[1]].slice(0, count), "reflexion").map(({ key }) => key);
    const all = keys(8);
    expect(new Set(all).size).toBe(all.length);
    for (let count = 1; count < 8; count += 1) expect(all.slice(0, keys(count).length)).toEqual(keys(count));
  });
});

describe("shownActions", () => {
  it("écarte une pensée encore vide, et toutes les pensées dans la vue « Résumé »", () => {
    const actions = [thought("  "), thought("Je compare."), tool("1", "Read")];
    expect(shownActions(actions, "normal")).toEqual(actions.slice(1));
    expect(shownActions(actions, "resume")).toEqual(actions.slice(2));
  });
});

describe("livePhrase", () => {
  const running = tool("1", "Bash", { status: "inProgress", startedAt: 1_000, input: { command: "python fig.py" } });
  const says = (label: string, kind = "action") => ({ label, kind });

  it("dit l'outil qui tourne avec sa commande et son chrono", () => {
    expect(livePhrase([running], [running], says(activeToolLabel(running)))).toMatchObject({
      key: "tool:1", code: "python fig.py", since: 1_000, icon: { cat: "command" },
    });
  });

  it("dit la question posée avant l'outil qui l'attend", () => {
    const phrase = livePhrase([running], [running], says("En attente de ta réponse", "waiting"));
    expect(phrase).toEqual({ key: "waiting", now: true, label: "En attente de ta réponse" });
  });

  it("dit la pensée qui s'écrit, pas l'outil d'avant", () => {
    const live: ActivityAction = { ...thought("Je compare"), live: { index: 4, before: "", text: "Je compare" } };
    expect(livePhrase([running, live], [], says("Réflexion en cours…", "thinking")))
      .toMatchObject({ key: "thought:1", at: 1, icon: { cat: "thinking" } });
  });

  it("compte les outils qui tournent ensemble, sous l'icône qu'ils partagent", () => {
    const other = tool("2", "Bash", { status: "inProgress" });
    const read = tool("3", "Read", { status: "inProgress" });
    const label = t("chat.tools-running", { n: 2 });
    expect(livePhrase([running, other], [running, other], says(label))).toMatchObject({ key: "tools", label, icon: { cat: "command" } });
    expect(livePhrase([running, read], [running, read], says(label)).icon).toEqual({ cat: "mixed" });
  });

  it("sans rien qui tourne, dit ce que l'agent attend, sans icône", () => {
    expect(livePhrase([tool("1", "Read")], [], says("En attente du modèle…", "processing")))
      .toEqual({ key: "idle:processing", idle: true, label: "En attente du modèle…" });
  });
});

// Chaque fichier modifié se lit à la place de l'appel qui l'a modifié.
import { beforeEach, describe, expect, it } from "vitest";
import { setLanguage } from "../../lib/i18n";
import { resetTestState } from "../../test/render";
import type { AgentEvent } from "../../lib/ws";
import { placeEdits, workActions, type EditEvent } from "./editRows";
import { summarizeActivity } from "./toolPresentation";

const user: AgentEvent = { kind: "user", text: "Corrige." };
const call = (id: string, path?: string, over: Record<string, unknown> = {}): AgentEvent => ({
  kind: "tool_update", id, name: "Edit", output: "", status: "completed", input: path ? { file_path: path } : {}, ...over,
} as AgentEvent);
const edit = (...paths: string[]): EditEvent => ({ kind: "edit", files: paths.map((path) => ({ path, add: 1, del: 0 })) });
/** « appel → modification », par leur position dans la conversation. */
const pairs = (events: AgentEvent[], turns = [{ startIndex: 0, endIndex: events.length }]) =>
  [...placeEdits(events, turns).byCall].map(([at, event]) => `${at}→${events.indexOf(event)}`);

beforeEach(() => { resetTestState(); setLanguage("fr"); });

describe("placeEdits", () => {
  it("rend chaque modification à son appel, même faites ensemble", () => {
    // Claude : les deux appels finissent, puis les deux modifications arrivent
    const events = [user, call("a", "/projet/un.py"), call("b", "/projet/deux.py"), edit("deux.py"), edit("un.py")];
    expect(pairs(events)).toEqual(["2→3", "1→4"]);
    expect(placeEdits(events, [{ startIndex: 0, endIndex: 5 }]).told).toEqual(new Set([3, 4]));
  });

  it("deux retouches du même fichier vont chacune à la sienne", () => {
    expect(pairs([user, call("a", "un.py"), edit("un.py"), call("b", "un.py"), edit("un.py")])).toEqual(["1→2", "3→4"]);
  });

  it("un patch sans fichier nommé porte la modification de plusieurs fichiers", () => {
    expect(pairs([user, call("p", undefined, { name: "apply_patch" }), edit("un.py", "deux.py")])).toEqual(["1→2"]);
  });

  it("un appel raté n'a rien modifié ; un appel fini passe devant celui qui tourne", () => {
    expect(pairs([user, call("a", "un.py", { status: "failed" }), edit("un.py")])).toEqual([]);
    expect(pairs([user, call("a", "un.py", { status: "running" }), call("b", "un.py"), edit("un.py")])).toEqual(["2→3"]);
  });

  it("laisse sa propre rangée à une modification sans appel, et ne la prête pas à la réponse d'avant", () => {
    const events = [user, call("a", "un.py"), user, edit("un.py")];
    expect(pairs(events, [{ startIndex: 0, endIndex: 2 }, { startIndex: 2, endIndex: 4 }])).toEqual([]);
  });

  it("ne prend pas pour une modification une commande dont le nom ressemble", () => {
    expect(pairs([user, call("a", "un.py", { name: "Read" }), edit("un.py")])).toEqual([]);
  });
});

describe("workActions", () => {
  const said = (events: AgentEvent[]) => summarizeActivity(workActions(events)).shortLabel;

  it("compte les fichiers que Codex modifie sans annoncer d'appel, une fois chacun", () => {
    const read = call("r", "a.py", { name: "Read" });
    expect(said([user, read, edit("un.py", "deux.py"), edit("un.py")])).toBe("2 modifications, 1 lecture");
  });

  it("compte les fichiers d'un patch, pas son appel", () => {
    expect(said([user, call("p", undefined, { name: "apply_patch", detail: "Apply patch" }), edit("un.py", "deux.py")]))
      .toBe("2 modifications");
  });

  it("ne compte pas une modification ratée", () => {
    expect(said([user, call("r", "a.py", { name: "Read" }), call("a", "un.py", { status: "failed" })])).toBe("1 lecture");
  });

  it("ne compte qu'une fois un fichier annoncé puis modifié", () => {
    expect(said([user, call("r", "a.py", { name: "Read" }), call("a", "/projet/un.py"), edit("un.py")]))
      .toBe("1 modification, 1 lecture");
  });
});

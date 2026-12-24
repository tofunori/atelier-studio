import { describe, expect, it } from "vitest";
import type { ProviderInfo } from "./providers";
import { chatSelection, qaPromotePayload, resolveSelection, startingSelection, threadModelKey } from "./quickAskModel";

describe("threadModelKey", () => {
  it("vise la clé que le chat écrit pour un fil", () => {
    expect(threadModelKey("abc")).toBe("atelier-studio.modelSel.thread:abc");
  });

  it("ne vise rien sans fil actif", () => {
    expect(threadModelKey(null)).toBeNull();
  });
});

describe("chatSelection", () => {
  it("lit le provider, le modèle et l'effort du fil actif", () => {
    const raw = JSON.stringify({
      activeProvider: "opencode",
      byProvider: {
        opencode: { model: "glm-5.3-flash", effort: "medium", permissionMode: "ask", fastMode: false },
        codex: { model: "gpt-5.5", effort: "high", permissionMode: "ask", fastMode: false },
      },
    });
    expect(chatSelection(raw)).toEqual({ provider: "opencode", model: "glm-5.3-flash", effort: "medium" });
  });

  it("comprend l'ancien objet plat", () => {
    const raw = JSON.stringify({ provider: "claude", model: "claude-opus-5", effort: "high" });
    expect(chatSelection(raw)).toEqual({ provider: "claude", model: "claude-opus-5", effort: "high" });
  });

  it("tolère un effort absent", () => {
    const raw = JSON.stringify({ activeProvider: "kimi", byProvider: { kimi: { model: "k2" } } });
    expect(chatSelection(raw)).toEqual({ provider: "kimi", model: "k2", effort: "" });
  });

  it("renvoie null quand le fil n'a rien enregistré", () => {
    expect(chatSelection(null)).toBeNull();
  });

  it("renvoie null sur du JSON illisible", () => {
    expect(chatSelection("{pas du json")).toBeNull();
  });

  it("renvoie null quand le provider actif n'a pas d'entrée", () => {
    const raw = JSON.stringify({ activeProvider: "codex", byProvider: { claude: { model: "x" } } });
    expect(chatSelection(raw)).toBeNull();
  });

  it("renvoie null quand le modèle est vide — rien à suivre", () => {
    const raw = JSON.stringify({ activeProvider: "codex", byProvider: { codex: { model: "" } } });
    expect(chatSelection(raw)).toBeNull();
  });
});

describe("qaPromotePayload", () => {
  it("rattache le fil promu au projet ouvert", () => {
    expect(
      qaPromotePayload({ qaId: "qa-1", newThreadId: "t-1", title: "va veut dire quoi", activeProject: "/proj/a" }),
    ).toEqual({
      type: "qaPromote",
      qaId: "qa-1",
      newThreadId: "t-1",
      title: "va veut dire quoi",
      projectRoot: "/proj/a",
    });
  });

  it("hors projet, la racine reste vide", () => {
    expect(
      qaPromotePayload({ qaId: "qa-1", newThreadId: "t-1", title: "x", activeProject: null }).projectRoot,
    ).toBe("");
  });
});

const agent = (id: string, over: Partial<ProviderInfo> = {}): ProviderInfo => ({
  id, label: id, kind: "cli", ok: true, version: null, models: [`${id}-1`, `${id}-2`], defaultModel: `${id}-1`,
  efforts: ["low", "medium", "high"],
  capabilities: { resume: false, steering: false, queue: false, goals: false, tools: false },
  ...over,
});

describe("point de départ chez un agent", () => {
  it("suit les réglages : le modèle choisi, puis son effort, puis celui de l'agent", () => {
    const defaults = {
      defaultModels: { codex: "codex-2" },
      defaultEfforts: { codex: "low" },
      modelEfforts: { "codex:codex-2": "medium" },
    };
    expect(startingSelection(agent("codex"), defaults)).toEqual({ provider: "codex", model: "codex-2", effort: "medium" });
    expect(startingSelection(agent("codex"), defaults, "codex-1")).toEqual({ provider: "codex", model: "codex-1", effort: "low" });
  });

  it("sans réglage, laisse l'effort en automatique", () => {
    expect(startingSelection(agent("codex")).effort).toBe("");
  });

  it("ignore un modèle préféré qui n'existe plus", () => {
    expect(startingSelection(agent("codex"), { defaultModels: { codex: "disparu" } }).model).toBe("codex-1");
    expect(startingSelection(agent("codex", { models: [], defaultModel: "" })).model).toBe("");
  });
});

describe("choix ramené à ce qui existe", () => {
  const catalog = [agent("codex"), agent("opencode")];

  it("garde un choix encore valable", () => {
    const wanted = { provider: "opencode", model: "opencode-2", effort: "low" };
    expect(resolveSelection(wanted, catalog)).toBe(wanted);
  });

  it("laisse la place à l'agent par défaut quand le sien n'est plus là, sinon au premier qui répond", () => {
    const gone = { provider: "grok", model: "grok-4.6", effort: "high" };
    expect(resolveSelection(gone, catalog, { defaultProvider: "opencode", defaultModels: { opencode: "opencode-2" } }))
      .toEqual({ provider: "opencode", model: "opencode-2", effort: "" });
    expect(resolveSelection(gone, catalog, { defaultProvider: "claude" }).provider).toBe("codex");
    expect(resolveSelection(gone, catalog).provider).toBe("codex");
  });

  it("remplace un modèle ou un effort disparu, pas le reste", () => {
    const defaults = { defaultEfforts: { opencode: "high" } };
    expect(resolveSelection({ provider: "opencode", model: "vieux", effort: "low" }, catalog, defaults))
      .toEqual({ provider: "opencode", model: "opencode-1", effort: "high" });
    expect(resolveSelection({ provider: "opencode", model: "opencode-2", effort: "ultra" }, catalog, defaults))
      .toEqual({ provider: "opencode", model: "opencode-2", effort: "high" });
  });

  it("attend la détection sans rien changer", () => {
    const wanted = { provider: "kimi", model: "k2", effort: "" };
    expect(resolveSelection(wanted, [])).toBe(wanted);
  });
});

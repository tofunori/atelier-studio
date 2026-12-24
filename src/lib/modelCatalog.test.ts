import { describe, expect, it } from "vitest";
import { codexSupportsFastMode, modelDisplayLabel, replaceRetiredModel } from "./modelCatalog";

describe("modelDisplayLabel", () => {
  it("conserve les libellés intégrés connus", () => {
    expect(modelDisplayLabel("codex", "gpt-5.6-sol")).toBe("GPT-5.6 Sol");
    expect(modelDisplayLabel("claude", "claude-opus-5")).toBe("Opus 5");
  });

  it("retire les préfixes techniques des modèles OpenCode", () => {
    expect(modelDisplayLabel("opencode", "openrouter/z-ai/glm-5.2")).toBe("GLM 5.2");
    expect(modelDisplayLabel("opencode", "opencode/claude-fable-5")).toBe("Claude Fable 5");
    expect(modelDisplayLabel("opencode", "kimi-for-coding/k3")).toBe("Kimi K3 · For Coding");
    expect(modelDisplayLabel("opencode", "openrouter/cohere/north-mini-code:free"))
      .toBe("North Mini Code · Free");
  });

  it("laisse les ids inconnus des autres providers intacts", () => {
    expect(modelDisplayLabel("custom", "org/model-x")).toBe("org/model-x");
  });

  it("préfère le libellé du catalogue vivant à celui intégré", () => {
    const live = { "claude-opus-5": "Opus 5 (CLI)" };
    expect(modelDisplayLabel("claude", "claude-opus-5", live)).toBe("Opus 5 (CLI)");
    // Modèle absent du catalogue vivant : repli sur le libellé intégré.
    expect(modelDisplayLabel("claude", "claude-sonnet-5", live)).toBe("Sonnet 5");
  });

  it("affiche les modèles d'Antigravity sous le nom que l'agent annonce", () => {
    // Aucun de ses libellés n'est codé en dur : sans catalogue vivant, l'id
    // brut s'affiche, et c'est l'agent qui fournit le nom officiel.
    expect(modelDisplayLabel("antigravity", "gemini-4-carbon")).toBe("gemini-4-carbon");
    expect(modelDisplayLabel("antigravity", "gemini-4-carbon", { "gemini-4-carbon": "Gemini 4 Carbon" })).toBe("Gemini 4 Carbon");
  });
});

describe("codexSupportsFastMode", () => {
  it("reconnaît les modèles Codex qui annoncent le niveau priority", () => {
    expect(codexSupportsFastMode("gpt-6-astra")).toBe(true);
    expect(codexSupportsFastMode("gpt-5.6-sol")).toBe(true);
    expect(codexSupportsFastMode("gpt-5.6-terra")).toBe(true);
    expect(codexSupportsFastMode("gpt-5.6-luna")).toBe(true);
    expect(codexSupportsFastMode("gpt-5.5")).toBe(true);
  });

  it("refuse les modèles Codex sans service_tier et les ids inconnus", () => {
    // service_tiers vide dans le catalogue codex-cli
    expect(codexSupportsFastMode("gpt-5.1-codex")).toBe(false);
    expect(codexSupportsFastMode("gpt-5.1-codex-max")).toBe(false);
    expect(codexSupportsFastMode("gpt-5.4-mini")).toBe(false);
    // modèles d'autres providers : jamais de niveau Fast
    expect(codexSupportsFastMode("claude-opus-5")).toBe(false);
    expect(codexSupportsFastMode("")).toBe(false);
  });
});

describe("routes Kimi K3 concurrentes", () => {
  it("distingue les deux passerelles qui servent le même modèle", () => {
    const forCoding = modelDisplayLabel("opencode", "kimi-for-coding/k3");
    const go = modelDisplayLabel("opencode", "opencode-go/kimi-k3");
    // Sans distinction, le picker affiche deux rangées identiques et le choix
    // de passerelle — le seul qui compte quand l'une des deux est HS —
    // devient impossible.
    expect(forCoding).not.toBe(go);
    expect(forCoding).toContain("Kimi K3");
    expect(go).toContain("Kimi K3");
  });
});

describe("replaceRetiredModel", () => {
  it("remplace un modèle Claude retiré par son successeur, [1m] compris", () => {
    expect(replaceRetiredModel("claude", "claude-opus-4-8[1m]")).toBe("claude-opus-5-6[1m]");
    expect(replaceRetiredModel("claude", "claude-fable-5")).toBe("claude-fable-5-2");
    expect(replaceRetiredModel("claude", "claude-fable-5-1[1m]")).toBe("claude-fable-5-2[1m]");
    expect(replaceRetiredModel("claude", "claude-sonnet-5")).toBe("claude-sonnet-5-6");
    expect(replaceRetiredModel("claude", "claude-opus-5-5[1m]")).toBe("claude-opus-5-6[1m]");
    expect(replaceRetiredModel("claude", "claude-sonnet-5-5")).toBe("claude-sonnet-5-6");
    expect(replaceRetiredModel("claude", "claude-haiku-4-5-20251001")).toBe("claude-haiku-5-5");
  });

  it("répare un choix « (disabled) » enregistré depuis le cache du CLI", () => {
    expect(replaceRetiredModel("claude", "cc-update-required-1[1m]")).toBe("claude-opus-5-6[1m]");
    expect(replaceRetiredModel("claude", "cc-update-required-2")).toBe("claude-sonnet-5-6");
  });

  it("laisse intacts les modèles actuels et les autres providers", () => {
    expect(replaceRetiredModel("claude", "claude-opus-5-6[1m]")).toBe("claude-opus-5-6[1m]");
    expect(replaceRetiredModel("opencode", "claude-opus-5")).toBe("claude-opus-5");
    expect(replaceRetiredModel("claude", "")).toBe("");
  });

  it("nomme les quatre modèles actuels", () => {
    expect(modelDisplayLabel("claude", "claude-opus-5-6")).toBe("Opus 5.6");
    expect(modelDisplayLabel("claude", "claude-sonnet-5-6")).toBe("Sonnet 5.6");
    expect(modelDisplayLabel("claude", "claude-haiku-5-5")).toBe("Haiku 5.5");
    expect(modelDisplayLabel("claude", "claude-fable-5-2")).toBe("Fable 5.2");
  });
});

describe("groupAntigravityModels", () => {
  it("range Claude et GPT à part, Gemini d'abord, ordre conservé", async () => {
    const { groupAntigravityModels } = await import("./modelCatalog");
    const models = [
      { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
      { id: "gemini-4-carbon", label: "Gemini 4 Carbon" },
      { id: "gpt-oss-120b", label: "GPT-OSS 120B" },
      { id: "orchestrator", label: "Orchestrator" },
    ];
    const groups = groupAntigravityModels(models, (m) => m.label);
    expect(groups.map((g) => [g.group, g.models.map((m) => m.id)])).toEqual([
      ["gemini", ["gemini-4-carbon", "orchestrator"]],
      ["claude-gpt", ["claude-opus-5-5", "gpt-oss-120b"]],
    ]);
  });

  it("un seul groupe quand rien n'est Claude ni GPT", async () => {
    const { groupAntigravityModels } = await import("./modelCatalog");
    expect(groupAntigravityModels([{ id: "gemini-3-8-flash" }], () => "Gemini 3.8 Flash")).toHaveLength(1);
  });
});

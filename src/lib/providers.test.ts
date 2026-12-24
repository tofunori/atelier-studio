import { describe, expect, it } from "vitest";
import { agentIsGone, commandsFor, linkableAgentProviders, newChatAgents, offeredProviders, type ProviderInfo } from "./providers";

function provider(id: string, over: Partial<ProviderInfo> = {}): ProviderInfo {
  return {
    id: id as ProviderInfo["id"], label: `${id[0].toUpperCase()}${id.slice(1)} Code`, kind: "cli", version: "1",
    ok: true, models: [], defaultModel: "", efforts: [], capabilities: { atelierSessionsMcp: true }, ...over,
  };
}

describe("linkableAgentProviders", () => {
  it("garde les CLI détectés qui annoncent le MCP atelier-sessions", () => {
    expect(linkableAgentProviders([
      provider("claude"),
      provider("codex", { ok: false }),
      provider("kimi", { capabilities: {} }),
      provider("glm", { kind: "api" }),
      provider("opencode"),
      provider("mistral"),
    ])).toEqual([
      { id: "claude", label: "Claude" },
      { id: "opencode", label: "OpenCode" },
    ]);
  });
});

describe("newChatAgents", () => {
  it("nomme les agents et range à la fin ceux qui ont été cherchés en vain", () => {
    expect(newChatAgents([provider("claude"), provider("kimi", { ok: false })])).toEqual([
      { id: "claude", label: "Claude", ok: true },
      { id: "codex", label: "Codex", ok: true },
      { id: "opencode", label: "OpenCode", ok: true },
      { id: "antigravity", label: "Antigravity", ok: true },
      { id: "kimi", label: "Kimi", ok: false },
    ]);
  });

  it("suit l'ordre des réglages et oublie les agents masqués", () => {
    const agents = newChatAgents([], { providerOrder: ["codex", "opencode"], hiddenProviders: ["kimi"] });
    expect(agents.map((agent) => agent.id)).toEqual(["codex", "opencode", "claude", "antigravity"]);
  });
});

describe("un agent retiré d'Atelier", () => {
  it("n'est plus proposé, même par un serveur plus ancien", () => {
    expect(offeredProviders([provider("claude"), provider("grok"), provider("glm", { kind: "api" })]).map((entry) => entry.id))
      .toEqual(["claude", "glm"]);
  });

  it("est connu pour parti avant même la liste du serveur", () => {
    expect(agentIsGone("grok", [])).toBe(true);
    expect(agentIsGone("grok", [provider("grok")])).toBe(true);
  });

  it("un fournisseur par API l'est quand la liste reçue ne l'a plus, un agent à installer jamais", () => {
    expect(agentIsGone("glm", [])).toBe(false);
    expect(agentIsGone("glm", [provider("glm", { kind: "api" })])).toBe(false);
    expect(agentIsGone("glm", [provider("claude")])).toBe(true);
    expect(agentIsGone("opencode", [provider("claude")])).toBe(false);
    expect(agentIsGone("", [provider("claude")])).toBe(false);
  });
});

describe("commandsFor", () => {
  const commands = [
    { name: "ref", source: "atelier" },
    ...["goal", "loop", "clear", "compact", "context", "plan", "status"].map((name) => ({ name, source: "builtin" })),
    { name: "essai", source: "project" }, { name: "albedo", source: "user" },
    { name: "compact", source: "opencode" }, { name: "essai", source: "opencode" }, { name: "context", source: "claude" },
  ];
  const menu = (info?: ProviderInfo) => commandsFor(info, commands).map((command) => `${command.source}/${command.name}`);

  it("montre ce que cet agent sait faire, chaque nom une seule fois", () => {
    expect(menu(provider("opencode", { capabilities: { skills: false } }))).toEqual([
      "atelier/ref", "builtin/clear", "builtin/status", "opencode/compact", "opencode/essai",
    ]);
    expect(menu(provider("claude", { capabilities: { permissions: true } }))).toEqual([
      "atelier/ref", "builtin/clear", "builtin/plan", "builtin/status", "project/essai", "user/albedo", "claude/context",
    ]);
    expect(menu(provider("codex", { capabilities: { goals: true, compact: true, permissions: true } }))).toEqual([
      "atelier/ref", "builtin/goal", "builtin/clear", "builtin/compact", "builtin/plan", "builtin/status", "project/essai", "user/albedo",
    ]);
  });

  it("un catalogue sans capacités garde tout, un nom une fois", () => {
    expect(menu()).toHaveLength(10);
    expect(menu(provider("claude", { capabilities: undefined }))).toEqual(menu());
  });
});

import { describe, expect, it } from "vitest";
import { linkableAgentProviders, newChatAgents, type ProviderInfo } from "./providers";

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
      provider("grok", { kind: "api" }),
      provider("opencode"),
      provider("mistral"),
    ])).toEqual([
      { id: "claude", label: "Claude" },
      { id: "opencode", label: "OpenCode" },
    ]);
  });
});

describe("newChatAgents", () => {
  it("nomme les six agents et range à la fin ceux qui ont été cherchés en vain", () => {
    expect(newChatAgents([provider("claude"), provider("kimi", { ok: false })])).toEqual([
      { id: "claude", label: "Claude", ok: true },
      { id: "codex", label: "Codex", ok: true },
      { id: "grok", label: "Grok", ok: true },
      { id: "opencode", label: "OpenCode", ok: true },
      { id: "antigravity", label: "Antigravity", ok: true },
      { id: "kimi", label: "Kimi", ok: false },
    ]);
  });

  it("suit l'ordre des réglages et oublie les agents masqués", () => {
    const agents = newChatAgents([], { providerOrder: ["codex", "opencode"], hiddenProviders: ["grok", "kimi"] });
    expect(agents.map((agent) => agent.id)).toEqual(["codex", "opencode", "claude", "antigravity"]);
  });
});

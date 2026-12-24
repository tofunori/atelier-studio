const PROVIDER_NAMES: Record<string, string> = {
  claude: "Claude", codex: "Codex", opencode: "OpenCode", kimi: "Kimi", antigravity: "Antigravity",
  // retirés d'Atelier, encore nommés dans leurs anciens chats
  grok: "Grok", gemini: "Gemini CLI",
};

/** Nom affiché du fournisseur (« Claude », pas l'identifiant brut). */
export function providerName(id: string): string {
  return PROVIDER_NAMES[id] ?? (id ? id.charAt(0).toUpperCase() + id.slice(1) : id);
}

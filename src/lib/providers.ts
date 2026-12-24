import { providerName } from "./providerName";
import type { ProviderId, Settings } from "./settings";

/** Capacités annoncées par le sidecar (plan 025, step 9) — le composer ne
 *  montre que les contrôles réellement supportés. Tous les champs sont
 *  optionnels : un vieux sidecar sans `capabilities` reste toléré (le front
 *  retombe alors sur le comportement historique). */
export type ProviderCapabilities = {
  reasoning?: boolean;
  resume?: boolean;
  steering?: boolean;
  queue?: boolean;
  goals?: boolean;
  tools?: boolean;
  toolOutput?: boolean;
  permissions?: boolean;
  interactiveInput?: boolean;
  mcpElicitation?: boolean;
  mcpTools?: boolean;
  /** Plan 057 — injection MCP atelier-sessions supportée. */
  atelierSessionsMcp?: boolean;
  mcpWidgets?: boolean;
  plugins?: boolean;
  skills?: boolean;
  /** Atelier joint le SKILL.md (`{type:"skill"}` + consigne) quand le prompt
   *  commence par `/nom` du catalogue — providers sans chargement natif des
   *  skills (kimi). */
  skillsAttach?: boolean;
  review?: boolean;
  structuredReview?: boolean;
  compact?: boolean;
  durableHistory?: boolean;
  /** Le provider accepte des inputs structurés avec images (plan 046). */
  imageInput?: boolean;
  /** Modes de permission acceptés par le harnais ([] = pas de sélecteur). */
  permissionModes?: string[];
};

// Renvoyé par le sidecar (providerStatus) — catalogue + détection.
export type ProviderInfo = {
  id: ProviderId;
  label: string;
  kind: "cli" | "api";
  version: string | null;
  ok: boolean;
  keyMissing?: boolean;
  models: string[];
  modelReasoning?: Record<string, {
    supported_efforts?: string[] | null;
    default_effort?: string | null;
    default_enabled?: boolean;
    mandatory?: boolean;
    supports_max_tokens?: boolean;
  }>;
  // Libellés officiels annoncés par le CLI (`{modelId: nom}`) — priment sur
  // BUILTIN_MODEL_LABELS, qui n'est plus qu'un repli hors ligne.
  modelLabels?: Record<string, string>;
  defaultModel: string;
  efforts: string[];
  capabilities?: ProviderCapabilities;
};

const NATIVE_COMMAND_CAPABILITY: Partial<Record<string, keyof ProviderCapabilities>> = {
  goal: "goals",
  compact: "compact",
  review: "review",
  permissions: "permissions",
  plan: "permissions",
  plugins: "plugins",
};

/** Exécutées par l'agent lui-même : le menu les montre quand il les annonce. */
const AGENT_COMMANDS = new Set(["context", "loop"]);

/** Une capability absente d'un catalogue moderne signifie « non supporté »;
 * l'absence du bloc capabilities entier conserve la compatibilité legacy. */
function providerAllowsCommand({ id, capabilities }: ProviderInfo, { name, source }: { name: string; source: string }): boolean {
  if (!capabilities) return true;
  if (source === "project" || source === "user") return capabilities.skills !== false;
  if (source !== "builtin") return source === "atelier" || source === id;
  const capability = NATIVE_COMMAND_CAPABILITY[name.toLowerCase()];
  return capability ? capabilities[capability] === true : !AGENT_COMMANDS.has(name);
}

/** Ce que le menu « / » propose chez cet agent : les commandes d'Atelier qu'il
 * permet, les siennes, et les compétences du disque s'il sait les lire. Un même
 * nom peut venir de deux endroits : le premier qui vaut l'emporte. */
export function commandsFor<T extends { name: string; source: string }>(info: ProviderInfo | undefined, commands: T[]): T[] {
  const names = new Set<string>();
  return commands.filter((command) => {
    if (names.has(command.name) || (info && !providerAllowsCommand(info, command))) return false;
    names.add(command.name);
    return true;
  });
}

/** Providers du picker : ordre des réglages, masqués filtrés — mais le
 *  provider du thread courant reste toujours visible (règle Synara). */
export function orderedVisibleProviders(
  list: ProviderInfo[],
  settings: Pick<Settings, "providerOrder" | "hiddenProviders">,
  currentProvider?: ProviderId | null,
): ProviderInfo[] {
  const order = settings.providerOrder ?? [];
  const hidden = new Set(settings.hiddenProviders ?? []);
  if (currentProvider) hidden.delete(currentProvider);
  const rank = (id: ProviderId) => {
    const i = order.indexOf(id);
    return i === -1 ? order.length + list.findIndex((p) => p.id === id) : i;
  };
  return list
    .filter((p) => !hidden.has(p.id))
    .sort((a, b) => rank(a.id) - rank(b.id));
}

export const AGENT_IDS = ["claude", "codex", "kimi", "opencode", "antigravity"];
/** Agents retirés d'Atelier (`RETIRED` côté Rust, registry.rs). Leurs chats
 *  restent lisibles et continuent avec un autre. */
export const RETIRED_AGENTS = ["grok", "gemini"];

/** Un serveur plus ancien que l'app peut encore annoncer un agent retiré. */
export function offeredProviders<T extends { id: string }>(providers: T[]): T[] {
  return providers.filter((entry) => !RETIRED_AGENTS.includes(entry.id));
}

/** Cet agent n'existe plus : retiré d'Atelier, ou fournisseur par API enlevé des
 *  réglages. Un agent qui manque seulement sur cette machine s'installe. */
export function agentIsGone(id: string, providers: ProviderInfo[]): boolean {
  if (RETIRED_AGENTS.includes(id)) return true;
  return Boolean(id) && providers.length > 0 && !AGENT_IDS.includes(id) && !providers.some((entry) => entry.id === id);
}

/** Qui répond : le premier de ces agents qui existe encore, sinon Claude. */
export function answeringAgent(providers: ProviderInfo[], ...wanted: (string | null | undefined)[]): string {
  return wanted.find((id) => id && !agentIsGone(id, providers)) ?? "claude";
}

export type ChatAgent = { id: string; label: string; ok: boolean };

/** Agents avec qui ouvrir un chat, dans l'ordre et sans les masqués des
 *  réglages, ceux qui manquent à la fin. Tant que la détection n'a rien dit
 *  d'un agent, il passe pour disponible. */
export function newChatAgents(
  providers: ProviderInfo[],
  settings: Partial<Pick<Settings, "providerOrder" | "hiddenProviders">> = {},
): ChatAgent[] {
  const order: string[] = settings.providerOrder ?? [];
  const hidden: string[] = settings.hiddenProviders ?? [];
  const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length + AGENT_IDS.indexOf(id));
  return AGENT_IDS
    .filter((id) => !hidden.includes(id))
    .sort((a, b) => rank(a) - rank(b))
    .map((id) => ({ id, label: providerName(id), ok: providers.find((entry) => entry.id === id)?.ok !== false }))
    .sort((a, b) => Number(b.ok) - Number(a.ok));
}

/** Agents qu'on peut lier à une conversation (mention Atelier, « continuer
 * avec ») : CLI détecté dont le harnais Rust confirme le MCP atelier-sessions. */
export function linkableAgentProviders(providers: ProviderInfo[]): { id: string; label: string }[] {
  return providers
    .filter((entry) => entry.ok && entry.kind !== "api" && entry.capabilities?.atelierSessionsMcp === true)
    .filter((entry) => AGENT_IDS.includes(entry.id))
    .map(({ id }) => ({ id, label: providerName(id) }));
}

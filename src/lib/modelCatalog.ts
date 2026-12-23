// Libellés seulement : la liste des modèles disponibles vient toujours du
// catalogue providerStatus du sidecar. Un id inconnu reste affiché tel quel.
export const BUILTIN_MODEL_LABELS: Record<string, Record<string, string>> = {
  claude: {
    "claude-fable-5-2": "Fable 5.2",
    "claude-opus-5-6": "Opus 5.6",
    "claude-sonnet-5-6": "Sonnet 5.6",
    "claude-haiku-5-5": "Haiku 5.5",
    // Anciens modèles retirés du sélecteur : libellés gardés pour l'historique
    // (reçus de tour, anciens fils). Voir RETIRED_CLAUDE_MODELS.
    "claude-fable-5-1": "Fable 5.1",
    "claude-fable-5": "Fable 5",
    "claude-opus-5-5": "Opus 5.5",
    "claude-opus-5": "Opus 5",
    "claude-opus-4-8": "Opus 4.8",
    "claude-sonnet-5-5": "Sonnet 5.5",
    "claude-sonnet-5": "Sonnet 5",
    "claude-haiku-4-5-20251001": "Haiku 4.5",
    "claude-haiku-4-5": "Haiku 4.5",
  },
  // Grok : aucun libellé en dur. `session/new` renvoie le `name` officiel de
  // chaque modèle, servi via providerStatus.modelLabels.
  codex: {
    "gpt-5.6-sol": "GPT-5.6 Sol",
    "gpt-5.6-terra": "GPT-5.6 Terra",
    "gpt-5.6-luna": "GPT-5.6 Luna",
    "gpt-5.5": "GPT-5.5",
    "gpt-5.1-codex-max": "GPT-5.1 Codex Max",
    "gpt-5.1-codex": "GPT-5.1 Codex",
  },
  // displayName officiels du CLI (`kimi provider list --json`, 0.26.0) — la
  // LISTE reste découverte dynamiquement, seul l'affichage est mappé ici.
  kimi: {
    "kimi-code/k3": "K3",
    "kimi-code/kimi-for-coding": "K2.7 Coding",
    "kimi-code/kimi-for-coding-highspeed": "K2.7 Coding Highspeed",
  },
  // Deux passerelles servent le MÊME modèle K3 : sans le suffixe de
  // passerelle, le picker affiche deux rangées « Kimi K3 » indiscernables
  // alors que c'est précisément la passerelle qu'on vient y choisir.
  opencode: {
    "kimi-for-coding/k3": "Kimi K3 · For Coding",
    "opencode-go/kimi-k3": "Kimi K3 · Go",
  },
};

// Modèles Claude retirés du catalogue (2026-10-31 ; Fable 5.1 le 2026-11-10 ;
// Opus 5.5 et Sonnet 5.5 le 2026-12-22) → leur remplaçant dans la
// même gamme. Sert à migrer un choix enregistré (défaut, favoris, efforts,
// sélection d'un fil) : un id retiré n'apparaît plus dans le sélecteur, le
// garder laisserait une coche ou une étoile orpheline.
export const RETIRED_CLAUDE_MODELS: Record<string, string> = {
  "claude-fable-5-1": "claude-fable-5-2",
  "claude-fable-5": "claude-fable-5-2",
  "claude-opus-5-5": "claude-opus-5-6",
  "claude-opus-5": "claude-opus-5-6",
  "claude-opus-4-8": "claude-opus-5-6",
  "claude-sonnet-5-5": "claude-sonnet-5-6",
  "claude-sonnet-5": "claude-sonnet-5-6",
  "claude-sonnet-4-5": "claude-sonnet-5-6",
  "claude-haiku-4-5": "claude-haiku-5-5",
  "claude-haiku-4-5-20251001": "claude-haiku-5-5",
  // Faux ids du CLI (« Opus 5.6 (disabled) », « Sonnet 5.6 (disabled) ») que le
  // sélecteur laissait choisir avant le 2026-12-22 : aucun tour ne part avec.
  "cc-update-required-1": "claude-opus-5-6",
  "cc-update-required-2": "claude-sonnet-5-6",
};

/** Remplace un id Claude retiré par son successeur, suffixe `[1m]` compris.
 * Tout autre id (autre provider, modèle actuel ou inconnu) revient tel quel. */
export function replaceRetiredModel(provider: string, model: string): string {
  if (provider !== "claude" || !model) return model;
  const is1m = model.endsWith("[1m]");
  const base = is1m ? model.slice(0, -"[1m]".length) : model;
  const next = RETIRED_CLAUDE_MODELS[base];
  if (!next) return model;
  return is1m ? `${next}[1m]` : next;
}

// Niveau de service Codex « Fast » (= service_tier `priority` de l'app-server).
// Ce n'est NI un modèle NI un effort : le catalogue Codex annonce par modèle
// `service_tiers: [{id:"priority", name:"Fast", description:"1.5x speed,
// increased usage"}]`. Seuls les modèles ci-dessous le déclarent (codex-cli
// 0.144.6) ; les autres (gpt-5.1-codex*, mini, auto-review) ont un
// `service_tiers` vide → contrôle désactivé côté UI, jamais de tier forcé.
export const CODEX_FAST_TIER_MODELS = [
  "gpt-6-astra",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-5.5",
  "gpt-5.4",
] as const;

/** `true` si ce modèle Codex expose le niveau de service priority (Fast). */
export function codexSupportsFastMode(model: string): boolean {
  return (CODEX_FAST_TIER_MODELS as readonly string[]).includes(model);
}

/** Scinde un libellé de modèle en route (« openrouter/ ») et nom court.
 *  La route recule d'un cran typographique dans la barre : c'est le modèle
 *  qui porte la lecture. Sans « / », tout le libellé est le nom. */
export function splitModelLabel(label: string): { route: string; name: string } {
  const cut = label.lastIndexOf("/") + 1;
  return { route: label.slice(0, cut), name: label.slice(cut) };
}

export function modelDisplayLabel(
  provider: string,
  model: string,
  // Libellés du catalogue vivant (providerStatus.modelLabels) : ils priment,
  // pour qu'un modèle publié par le CLI s'affiche sans toucher au code.
  dynamicLabels?: Record<string, string> | null,
): string {
  const live = dynamicLabels?.[model];
  if (live) return live;
  const known = BUILTIN_MODEL_LABELS[provider]?.[model];
  if (known) return known;
  if (provider !== "opencode") return model;

  // OpenCode renvoie des ids routés (`opencode/...`, `openrouter/...`, etc.).
  // Le provider est déjà visible dans l'en-tête du picker : n'afficher que le
  // nom humain du modèle, tout en conservant l'id exact pour l'envoi/tooltip.
  const leaf = model.split("/").filter(Boolean).pop() ?? model;
  const free = /(?::|-)(?:free)$/i.test(leaf);
  const base = leaf.replace(/(?::|-)(?:free)$/i, "");
  const words = base.split("-").filter(Boolean).map((word) => {
    const lower = word.toLowerCase();
    const exact: Record<string, string> = {
      auto: "Auto",
      claude: "Claude",
      code: "Code",
      coder: "Coder",
      deepseek: "DeepSeek",
      flash: "Flash",
      glm: "GLM",
      gpt: "GPT",
      grok: "Grok",
      kimi: "Kimi",
      minimax: "MiniMax",
      mimo: "MiMo",
      nano: "Nano",
      nemotron: "Nemotron",
      north: "North",
      opus: "Opus",
      pro: "Pro",
      qwen: "Qwen",
      sonnet: "Sonnet",
      spark: "Spark",
      terra: "Terra",
      luna: "Luna",
      sol: "Sol",
      ultra: "Ultra",
    };
    if (exact[lower]) return exact[lower];
    if (/^(?:m|k|hy)\d/i.test(word)) return word.toUpperCase();
    const qwen = /^qwen(.+)$/i.exec(word);
    if (qwen) return `Qwen ${qwen[1]}`;
    return word.charAt(0).toUpperCase() + word.slice(1);
  });
  return `${words.join(" ")}${free ? " · Free" : ""}` || model;
}

/** Le nom d'un modèle dont on n'a que l'identifiant, sans son fournisseur
 *  (relevés d'usage). Un modèle inconnu garde le sien. */
export function modelName(model: string): string {
  const base = model.replace(/\[1m\]$/, "");
  const known = Object.values(BUILTIN_MODEL_LABELS).find((labels) => labels[base])?.[base];
  return known ?? (base.includes("/") ? modelDisplayLabel("opencode", base) : base);
}

/** Antigravity compte Claude et GPT sur un quota séparé de celui de Gemini :
 * le menu des modèles les range en deux groupes, Gemini d'abord. L'ordre de
 * chaque groupe (favoris en tête) est celui reçu. */
export type ModelQuotaGroup = "gemini" | "claude-gpt";

export function antigravityQuotaGroup(id: string, label: string): ModelQuotaGroup {
  const leaf = id.split("/").pop() ?? id;
  return /^(claude|gpt)\b/i.test(label) || /^(claude|gpt)[-_]/i.test(leaf) ? "claude-gpt" : "gemini";
}

export function groupAntigravityModels<T extends { id: string }>(
  models: T[], label: (m: T) => string,
): { group: ModelQuotaGroup; models: T[] }[] {
  const order: ModelQuotaGroup[] = ["gemini", "claude-gpt"];
  return order
    .map((group) => ({ group, models: models.filter((m) => antigravityQuotaGroup(m.id, label(m)) === group) }))
    .filter((section) => section.models.length > 0);
}

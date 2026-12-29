// Search the real translated labels without mounting every provider panel.
import { t, type I18nKey } from "../../lib/i18n";
import { onMac } from "../../lib/shortcutLabel";
import { SECTIONS, type SectionId } from "./sections";

export const SEARCH_LABELS: Record<SectionId, readonly I18nKey[]> = {
  general: [
    "language.label",
    "settings.time-format",
    "settings.group.agents",
    "settings.default-claude-effort",
    "settings.default-codex-effort",
    "settings.group.tools",
    "settings.permission-default",
    "settings.web-search",
    "settings.group.conversations",
    "settings.thread-order",
    "settings.chat-titles",
    "settings.group.notifications",
    "settings.notifications-system",
    "settings.notifications-in-app",
    "settings.notifications-test",
    "settings.group.updates",
    "settings.update-auto",
    "settings.additional-dirs",
    "settings.sidecar",
    "settings.pasted-images",
    "settings.remote-devices",
  ],
  claude: [
    "settings.claude-connector",
    "settings.claude-access",
    "settings.claude-url",
    "settings.claude-folders",
    "settings.claude-add-folder",
    "settings.claude-security",
    "settings.claude-code",
    "settings.claude-disconnect",
    "settings.claude-activity",
  ],
  environnement: [
    "settings.group.agents",
    "settings.group.tools",
    "setup.welcome-row",
    "tour.row",
  ],
  apparence: [
    "settings.interface",
    "settings.theme",
    "settings.base-size",
    "settings.density",
    "settings.reading",
    "settings.chat-text-size",
    "settings.reading-width",
    "settings.interline",
    "settings.code-contrast",
    "settings.group.theme",
    "settings.group.colors",
    "settings.accent",
    "settings.bg",
    "settings.text",
    "settings.group.typography",
    "settings.ui-font",
    "settings.code-font",
    "settings.smoothing",
    "chat.transcript-view",
    "settings.stream-fade",
    "settings.display-timestamps",
  ],
  modeles: [
    "settings.default-provider",
    "settings.models-new-thread",
    "settings.models-picker-order",
    "settings.api-providers",
    "settings.api-add",
    "settings.models-slug-group",
    "settings.slug-add",
  ],
  atelier: [
    "settings.auto-refresh",
    "settings.recipes",
    "settings.group.gallery-exts",
    "settings.review",
    "settings.autoreview-enable",
    "settings.autoreview-agent",
    "settings.autoreview-trigger",
    "settings.phrase",
    "settings.phrase-model",
    "appsnap.enable",
    "appsnap.sound",
    "appsnap.group.permissions",
    "appsnap.input-monitoring",
    "appsnap.screen-recording",
    "appsnap.accessibility",
    "appsnap.status",
    "settings.gallery-folder",
  ],
  integrations: [
    "settings.integrations-ssh-host",
    "settings.integrations-ragdoc-root",
    "settings.integrations-gbrain-mode",
    "settings.integrations-compute",
    "settings.integrations-nas",
    "settings.integrations-gateway",
    "settings.integrations-narval",
    "settings.integrations-rorqual",
    "settings.integrations-references",
    "settings.integrations-crossref",
    "settings.integrations-zotero",
  ],
  consignes: [],
  specialistes: [
    "specialistes.import",
  ],
  memoire: [
    "memoire.injection",
    "memoire.extraction",
    "memoire.group-list",
    "memoire.group-import",
  ],
};

const GROUP_LABELS = new Set<I18nKey>([
  "settings.group.agents", "settings.group.updates", "settings.group.tools", "settings.group.conversations",
  "settings.remote-devices", "settings.interface", "settings.reading", "settings.group.theme",
  "settings.group.colors", "settings.group.typography", "settings.models-picker-order",
  "settings.api-providers", "settings.models-slug-group", "settings.review", "settings.phrase", "appsnap.group.permissions",
  "settings.integrations-compute", "settings.integrations-references", "memoire.group-list",
]);

/** Ces rangées n'existent que sur Mac : ailleurs, la recherche n'y mène pas. */
const MAC_ONLY = new Set<I18nKey>([
  "settings.remote-devices", "settings.smoothing", "appsnap.enable", "appsnap.sound", "appsnap.group.permissions",
  "appsnap.input-monitoring", "appsnap.screen-recording", "appsnap.accessibility", "appsnap.status",
]);

export function searchSettings(query: string) {
  const normalize = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
  const words = normalize(query.trim()).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  // un nom propre, le même dans les deux langues
  const github = { section: "general" as SectionId, label: "GitHub", category: t("settings.general"), target: "group:GitHub" as string | null };
  return [...SECTIONS.flatMap(section => [
    { section: section.id, label: t(section.labelKey), category: t(section.labelKey), target: null as string | null },
    ...SEARCH_LABELS[section.id].filter(key => onMac() || !MAC_ONLY.has(key)).map(key => ({ section: section.id, label: t(key), category: t(section.labelKey), target: `${GROUP_LABELS.has(key) ? "group:" : ""}${t(key)}` as string | null })),
  ]), github].filter(entry => words.every(word => normalize(`${entry.label} ${entry.category}`).includes(word)));
}

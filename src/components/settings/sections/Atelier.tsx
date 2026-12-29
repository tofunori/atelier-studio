// Réglages › Atelier : la galerie et ses fichiers, la vérification des
// réponses, la phrase citée, la capture d'une autre app (AppSnapGroup, Mac seulement) et, tout
// au bout, le dossier d'une autre galerie.
import { Advanced, Group, Row, Toggle } from "../primitives";
import type { SectionProps } from "../shared";
import type { Settings } from "../../../lib/settings";
import { effortName } from "../../../lib/effortOrder";
import { t } from "../../../lib/i18n";
import { onMac } from "../../../lib/shortcutLabel";
import { Select } from "../../ui";
import { Input } from "../../shadcn/input";
import { AppSnapGroup } from "./AppSnapGroup";
import { PhraseModelRow } from "./PhraseModelRow";

/** Une poignée d'agents éprouvés pour relire : pas de catalogue à porter. */
const REVIEWERS = [
  { agent: "codex:gpt-5.5", name: "GPT-5.5", effort: "high" },
  { agent: "codex:gpt-5.5", name: "GPT-5.5", effort: "medium" },
  { agent: "claude:claude-opus-5-6", name: "Opus 5.6", effort: "high" },
  { agent: "claude:claude-sonnet-5-6", name: "Sonnet 5.6", effort: "high" },
];

export default function Atelier(p: SectionProps) {
  const save = (patch: Partial<Settings>) => { p.set(patch); p.onSaved(); };
  const s = p.s;
  const projects = p.projects ?? [];

  function setProjectTypes(root: string, value: string) {
    const next = { ...(s.galleryExtsByProject ?? {}) };
    if (value.trim()) next[root] = value;
    else delete next[root];
    save({ galleryExtsByProject: next });
  }

  return (
    <>
      <h1>{t("settings.atelier")}</h1>
      <p className="set-sub">{t("settings.atelier-sub")}</p>

      <Group>
        <Row title={t("settings.auto-refresh")} desc={t("settings.auto-refresh-desc")}>
          <Toggle label={t("settings.auto-refresh")} checked={s.autoRefreshAtelier} onChange={(v) => save({ autoRefreshAtelier: v })} />
        </Row>
        <Row title={t("settings.recipes")} desc={t("settings.recipes-desc")}>
          <Toggle label={t("settings.recipes")} checked={s.recipes === true} onChange={(v) => save({ recipes: v })} />
        </Row>
        <Row title={t("settings.group.gallery-exts")} desc={t("settings.gallery-exts-desc")}>
          <Input className="set-text" aria-label={t("settings.group.gallery-exts")} placeholder="png, svg, pdf, html, md…"
            value={s.galleryExts} onChange={(e) => save({ galleryExts: e.target.value })} />
        </Row>
      </Group>

      <Group label={t("settings.review")}>
        <Row title={t("settings.autoreview-enable")} desc={t("settings.autoreview-enable-desc")}>
          <Toggle label={t("settings.autoreview-enable")} checked={s.autoReview.enabled}
            onChange={(v) => save({ autoReview: { ...s.autoReview, enabled: v } })} />
        </Row>
        <Row title={t("settings.autoreview-agent")} desc={t("settings.autoreview-agent-desc")}>
          <Select
            title={t("settings.autoreview-agent")}
            value={`${s.autoReview.provider}:${s.autoReview.model}:${s.autoReview.effort}`}
            onChange={(value) => {
              const [provider, model, effort] = value.split(":");
              save({ autoReview: { ...s.autoReview, provider: provider as "claude" | "codex", model, effort } });
            }}
            options={REVIEWERS.map(({ agent, name, effort }) => ({ value: `${agent}:${effort}`, label: `${name} · ${effortName(effort)}` }))}
          />
        </Row>
        <Row title={t("settings.autoreview-trigger")}>
          <Select
            title={t("settings.autoreview-trigger")}
            value={s.autoReview.trigger}
            onChange={(value) => save({ autoReview: { ...s.autoReview, trigger: value as "always" | "files-changed" | "manual" } })}
            options={[
              { value: "files-changed", label: t("settings.autoreview-files") },
              { value: "always", label: t("settings.autoreview-always") },
              { value: "manual", label: t("settings.autoreview-manual") },
            ]}
          />
        </Row>
      </Group>

      <Group label={t("settings.phrase")}>
        <PhraseModelRow s={s} ws={p.ws} save={save} />
      </Group>

      {projects.length > 0 && (
        <Advanced label={t("settings.gallery-exts-by-project")}>
          <Group>
            {projects.map((root) => (
              <Row key={root} title={root.split("/").pop() || root} detail={root}>
                <Input className="set-text" aria-label={root.split("/").pop() || root}
                  placeholder={s.galleryExts || t("settings.gallery-exts-inherit")}
                  value={(s.galleryExtsByProject ?? {})[root] ?? ""}
                  onChange={(e) => setProjectTypes(root, e.target.value)} />
              </Row>
            ))}
          </Group>
        </Advanced>
      )}
      {onMac() && (
        <Advanced label={t("appsnap.fold")}>
          <AppSnapGroup
            enabled={s.enableAppSnap}
            sound={s.appSnapPlaySound}
            onEnabled={(enableAppSnap) => save({ enableAppSnap })}
            onSound={(appSnapPlaySound) => save({ appSnapPlaySound })}
          />
        </Advanced>
      )}
      <Advanced>
        <Group>
          <Row title={t("settings.gallery-folder")} desc={t("settings.gallery-folder-desc")}>
            <Input className="set-text" aria-label={t("settings.gallery-folder")} value={s.galleryPath}
              onChange={(e) => save({ galleryPath: e.target.value })} />
          </Row>
        </Group>
      </Advanced>
    </>
  );
}

// Réglages › Général : la langue et l'heure, les choix de départ des agents, les
// conversations, GitHub, les notifications, les mises à jour ; en replis, les
// appareils distants, puis l'état du serveur Atelier et les images collées.
//
// L'effort par défaut d'un fournisseur se règle ici (`defaultEffort`) ; le
// modèle et le fournisseur de départ, là où on voit les modèles
// (Models.tsx), et l'effort d'un modèle précis dans sa table.
import { useEffect, useState } from "react";
import { confirm as tauriConfirm } from "@tauri-apps/plugin-dialog";
import { Advanced, Group, Row, Toggle } from "../primitives";
import type { SectionProps, SetupStatus } from "../shared";
import type { Settings } from "../../../lib/settings";
import { formatFileSize } from "../../../lib/fileSize";
import { effortName } from "../../../lib/effortOrder";
import { clockText } from "../../../lib/dateText";
import { setLanguage, t } from "../../../lib/i18n";
import { onMac } from "../../../lib/shortcutLabel";
import { BUILD_IDENTITY, versionWithBuild } from "../../../lib/buildIdentity";
import { Button, InlineNotice, Select, StatusBadge } from "../../ui";
import { Textarea } from "../../shadcn/textarea";
import { GitHubGroup } from "./GitHubGroup";
import { NotificationsGroup } from "./NotificationsGroup";
import { RemoteDevicesGroup } from "./RemoteDevicesGroup";
import { UpdatesGroup } from "./UpdatesGroup";

const CLAUDE_EFFORTS = ["", "low", "medium", "high", "xhigh", "max"];
const CODEX_EFFORTS = ["", "low", "medium", "high", "xhigh"];
/** L'heure qui sert d'exemple aux deux formats : « 14 h 05 », « 2 h 05 p.m. ». */
const SAMPLE_TIME = new Date(2026, 0, 1, 14, 5);
const effortOption = (level: string) => ({ value: level, label: level ? effortName(level) : t("common.auto-default") });

export default function General(p: SectionProps) {
  // Un seul point de sortie : toute écriture confirme (« Enregistré »).
  const save = (patch: Partial<Settings>) => { p.set(patch); p.onSaved(); };
  const s = p.s;

  const [status, setStatus] = useState<{ port: number | null; pastedCount: number; pasteDir: string } | null>(null);
  const [pasted, setPasted] = useState<{ name: string; size: number; mtime: number; dataURL?: string }[] | null>(null);
  const [retitleStatus, setRetitleStatus] = useState("");
  const [setup, setSetup] = useState<SetupStatus | null>(null);

  // Cette section n'écoute que les messages de ses propres rangées. Quitter
  // Général avant la réponse à « Régénérer » perd l'avis, pas le travail.
  useEffect(() => {
    if (!p.ws || p.ws.readyState !== 1) return;
    const onMsg = (e: MessageEvent) => {
      const m = JSON.parse(e.data);
      if (m.type === "status") setStatus(m);
      if (m.type === "pastedCleared") {
        p.ws!.send(JSON.stringify({ type: "status" }));
        p.ws!.send(JSON.stringify({ type: "listPasted" }));
      }
      if (m.type === "pastedList") setPasted(m.files ?? []);
      if (m.type === "retitleAllDone") {
        setRetitleStatus(m.running ? t("settings.retitle-running") : t("settings.retitle-done", { count: m.renamed }));
      }
      if (m.type === "setupStatus") setSetup(m.status ?? null);
    };
    p.ws.addEventListener("message", onMsg);
    p.ws.send(JSON.stringify({ type: "status" }));
    p.ws.send(JSON.stringify({ type: "listPasted" }));
    p.ws.send(JSON.stringify({ type: "setupStatus" }));
    return () => p.ws?.removeEventListener("message", onMsg);
  }, [p.ws]);

  // Le port vient du message `status`, le reste de `setupStatus`.
  const serverDesc = setup
    ? t("settings.sidecar-desc-full", {
      appVersion: versionWithBuild(setup.sidecar.appVersion, BUILD_IDENTITY),
      pid: setup.sidecar.pid,
      port: status?.port ?? "?",
    })
    : (status ? t("settings.sidecar-desc", { port: status.port }) : "…");

  return (
    <>
      <h1>{t("settings.general")}</h1>
      <p className="set-sub">{t("settings.general-sub")}</p>

      <Group>
        <Row title={t("language.label")}>
          <Select
            title={t("language.label")}
            value={s.language}
            onChange={(value) => {
              const language = value as Settings["language"];
              setLanguage(language);
              save({ language });
            }}
            options={[
              { value: "fr", label: t("language.fr") },
              { value: "en", label: t("language.en") },
              { value: "system", label: t("language.system") },
            ]}
          />
        </Row>
        <Row title={t("settings.time-format")}>
          <Select
            title={t("settings.time-format")}
            value={s.timeFormat}
            onChange={(value) => save({ timeFormat: value as Settings["timeFormat"] })}
            options={[
              { value: "system", label: t("settings.time-format-auto") },
              { value: "24h", label: clockText(SAMPLE_TIME, "24h") },
              { value: "12h", label: clockText(SAMPLE_TIME, "12h") },
            ]}
          />
        </Row>
      </Group>

      <Group label={t("settings.group.agents")}>
        <Row title={t("settings.default-claude-effort")}>
          <Select
            title={t("settings.default-claude-effort")}
            value={s.defaultEffort.claude}
            onChange={(value) => save({ defaultEffort: { ...s.defaultEffort, claude: value } })}
            options={CLAUDE_EFFORTS.map(effortOption)}
          />
        </Row>
        <Row title={t("settings.default-codex-effort")}>
          <Select
            title={t("settings.default-codex-effort")}
            value={s.defaultEffort.codex}
            onChange={(value) => save({ defaultEffort: { ...s.defaultEffort, codex: value } })}
            options={CODEX_EFFORTS.map(effortOption)}
          />
        </Row>
      </Group>

      <Group label={t("settings.group.tools")}>
        <Row title={t("settings.permission-default")} desc={t("settings.permission-default-desc")}>
          <Select
            title={t("settings.permission-default")}
            value={s.defaultPermissionMode}
            onChange={(value) => save({ defaultPermissionMode: value })}
            options={[
              { value: "auto", label: t("permission.auto") },
              { value: "bypassPermissions", label: t("permission.full") },
              { value: "acceptEdits", label: t("permission.accept-edits") },
              { value: "default", label: t("action.ask-default") },
              { value: "plan", label: t("permission.plan") },
            ]}
          />
        </Row>
        <Row title={t("settings.web-search")} desc={t("settings.web-search-desc")}>
          <Toggle label={t("settings.web-search")} checked={s.webSearch} onChange={(v) => save({ webSearch: v })} />
        </Row>
      </Group>

      <Group label={t("settings.group.conversations")}>
        <Row title={t("settings.thread-order")} desc={t("settings.thread-order-desc")}>
          <Select
            title={t("settings.thread-order")}
            value={s.threadOrder}
            onChange={(value) => save({ threadOrder: value as Settings["threadOrder"] })}
            options={[
              { value: "recent", label: t("settings.thread-order-recent") },
              { value: "manual", label: t("settings.thread-order-manual") },
            ]}
          />
        </Row>
        <Row title={t("settings.chat-titles")} desc={t("settings.chat-titles-desc")}>
          {retitleStatus && <InlineNotice tone="info" className="set-notice">{retitleStatus}</InlineNotice>}
          <Button
            disabled={p.ws?.readyState !== 1}
            onClick={() => {
              setRetitleStatus(t("settings.running"));
              p.ws?.send(JSON.stringify({ type: "retitleAll" }));
            }}
          >
            {t("action.generate-chat-titles")}
          </Button>
        </Row>
      </Group>

      <GitHubGroup connected={p.ws?.readyState === 1} onSaved={p.onSaved} />

      <NotificationsGroup onSaved={p.onSaved} />

      <UpdatesGroup onSaved={p.onSaved} />

      {/* L'app iPhone envoie ici : « Réglages, Général, Avancé, Appareils
          distants ». La passerelle n'existe que sur Mac. */}
      <Advanced>
        <Group>
          <Row title={t("settings.additional-dirs")} desc={t("settings.additional-dirs-desc")}>
            <Textarea aria-label={t("settings.additional-dirs")} className="set-text" rows={3} value={s.additionalDirectories}
              onChange={(e) => save({ additionalDirectories: e.target.value })} />
          </Row>
        </Group>
        {onMac() && <RemoteDevicesGroup />}
      </Advanced>
      <Advanced label={t("settings.maintenance")}>
        <Group>
          <Row title={t("settings.sidecar")} desc={serverDesc} detail={setup?.sidecar.dir}>
            <StatusBadge status={p.ws?.readyState === 1 ? "success" : "warning"}>
              {p.ws?.readyState === 1 ? t("settings.connected") : t("settings.disconnected")}
            </StatusBadge>
          </Row>
          <Row title={t("settings.pasted-images")} detail={status?.pasteDir}
            desc={status ? t("settings.pasted-images-desc", { count: status.pastedCount }) : "…"}>
            <Button variant="ghost" className="set-btn quiet" disabled={!status?.pastedCount}
              onClick={async () => {
                const ok = await tauriConfirm(t("settings.clear-pasted-confirm"), { kind: "warning" }).catch(() => false);
                if (ok && p.ws?.readyState === 1) p.ws.send(JSON.stringify({ type: "clearPasted" }));
              }}>
              {t("action.clear")}
            </Button>
          </Row>
          {pasted && pasted.length > 0 && (
            <div className="pasted-grid">
              {pasted.map((f) => (
                <figure key={f.name} className="pasted-thumb" title={`${f.name} · ${formatFileSize(f.size)}`}>
                  {f.dataURL ? (
                    <img src={f.dataURL} alt={f.name} loading="lazy" />
                  ) : (
                    <span className="pasted-ext">{f.name.split(".").pop()?.toUpperCase()}</span>
                  )}
                  <figcaption>{f.name}</figcaption>
                </figure>
              ))}
            </div>
          )}
        </Group>
      </Advanced>
    </>
  );
}

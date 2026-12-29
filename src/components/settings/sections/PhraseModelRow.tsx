// Réglages › Atelier : le modèle qui cherche, dans un article, la phrase que
// cite un Word. La liste est celle des agents, telle que le compte l'annonce.
import { useEffect, useState } from "react";
import { Row } from "../primitives";
import type { ProviderCatalogRow } from "../shared";
import { buildModelRows } from "../models/buildModelRows";
import type { Settings } from "../../../lib/settings";
import { modelDisplayLabel } from "../../../lib/modelCatalog";
import { t } from "../../../lib/i18n";
import { Select, type SelectOptionGroup } from "../../ui";

/** Ceux qui répondent d'un coup, sans outil (`AGENTS`, zotero_phrase.rs). */
const AGENTS = ["claude", "codex"];

export function PhraseModelRow({ s, ws, save }: { s: Settings; ws: WebSocket | null; save: (patch: Partial<Settings>) => void }) {
  const [agents, setAgents] = useState<ProviderCatalogRow[]>([]);
  useEffect(() => {
    if (ws?.readyState !== 1) return;
    const hear = (event: MessageEvent) => {
      const message: { type?: string; providers?: ProviderCatalogRow[] } | null = JSON.parse(event.data);
      if (message?.type !== "providerStatus" || !Array.isArray(message.providers)) return;
      const { providers } = message;
      setAgents(AGENTS.flatMap((id) => providers.filter((row) => row.id === id && row.ok)));
    };
    ws.addEventListener("message", hear);
    ws.send(JSON.stringify({ type: "providerStatus" }));
    return () => ws.removeEventListener("message", hear);
  }, [ws]);

  const { provider, model } = s.phraseAssist;
  const chosen = `${provider}:${model}`;
  const { rows } = buildModelRows(agents, s);
  const groups: SelectOptionGroup[] = agents.map(({ id, label }) => ({
    label,
    options: rows.filter((row) => row.provider === id).map((row) => ({ value: row.key, label: row.label })),
  }));
  // Le choix reste lisible avant la liste, et si son agent n'y est plus.
  if (!rows.some((row) => row.key === chosen)) groups.unshift({ options: [{ value: chosen, label: modelDisplayLabel(provider, model) }] });

  return (
    <Row title={t("settings.phrase-model")} desc={t("settings.phrase-model-desc")}>
      <Select title={t("settings.phrase-model")} value={chosen} groups={groups} onChange={(value) => {
        const cut = value.indexOf(":");
        save({ phraseAssist: { provider: value.slice(0, cut), model: value.slice(cut + 1) } });
      }} />
    </Row>
  );
}

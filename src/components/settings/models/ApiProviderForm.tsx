// Fournisseur par API : ajout et modification (Réglages › Modèles › Avancé).
// Une rangée par réponse, comme le reste des réglages. La saisie, la détection
// des modèles et l'envoi vivent ici ; la section ne sait que si le formulaire
// est ouvert.
import { useEffect, useState } from "react";
import { Button, InlineNotice, SearchField, SegmentedControl } from "../../ui";
import { Checkbox, CheckboxIndicator } from "../../shadcn/checkbox";
import { Input } from "../../shadcn/input";
import { t, type I18nKey } from "../../../lib/i18n";
import { Row } from "../primitives";
import type { ApiProviderRow } from "../shared";
import "./ApiProviderForm.css";

type DetectedModel = { id: string; label?: string; reasoning?: unknown };

// Un catalogue comme celui d'OpenRouter publie des centaines de modèles : on
// le cherche, on ne le parcourt pas.
const SHOWN_MODELS = 200;

/** Pourquoi une détection n'a rien rendu (`reason` du serveur). */
const DETECT_FAILED: Record<string, I18nKey> = {
  "no-key": "settings.api-detect-no-key",
  "bad-key": "settings.api-detect-bad-key",
  "not-found": "settings.api-detect-not-found",
  unreachable: "settings.api-detect-unreachable",
};

const splitIds = (text: string) => [...new Set(text.split(",").map((id) => id.trim()).filter(Boolean))];

export function ApiProviderForm({ ws, provider, onClose }: {
  ws: WebSocket | null;
  /** null : un nouveau fournisseur ; le serveur lui choisit un identifiant. */
  provider: ApiProviderRow | null;
  onClose: () => void;
}) {
  const [label, setLabel] = useState(provider?.label ?? "");
  const [baseURL, setBaseURL] = useState(provider?.baseURL ?? "");
  const [protocol, setProtocol] = useState(provider?.protocol ?? "openai");
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState(provider?.models.join(", ") ?? "");
  const [detected, setDetected] = useState<DetectedModel[] | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState<"detect" | "save" | null>(null);

  useEffect(() => {
    if (!ws || !waiting) return;
    const onMessage = (event: MessageEvent) => {
      const message = JSON.parse(event.data);
      if (waiting === "detect" && message.type === "apiModels") {
        setWaiting(null);
        setDetected(message.models ?? null);
        const failed = DETECT_FAILED[message.reason];
        setError(failed ? t(failed) : message.error ?? "");
      }
      // Fermé seulement une fois enregistré : un refus garde la saisie.
      if (waiting === "save" && message.type === "apiProviders") onClose();
      if (waiting === "save" && message.type === "error") {
        setWaiting(null);
        setError(message.message ?? "");
      }
    };
    ws.addEventListener("message", onMessage);
    return () => ws.removeEventListener("message", onMessage);
  }, [ws, waiting, onClose]);

  const online = ws?.readyState === 1;
  const selected = splitIds(models);
  const address = baseURL.trim();
  const complete = Boolean(label.trim() && address && selected.length);
  const connection = {
    id: provider?.id ?? "",
    baseURL: address,
    protocol,
    ...(apiKey ? { apiKey } : {}),
  };

  const send = (kind: "detect" | "save", message: object) => {
    if (!online) return;
    setWaiting(kind);
    setError("");
    ws.send(JSON.stringify(message));
  };
  const detect = () => {
    setDetected(null);
    setQuery("");
    send("detect", { type: "listApiModels", provider: connection });
  };
  const save = () => {
    // Ce que la détection a appris d'un modèle (ses paliers de raisonnement)
    // le suit ; à défaut, ce qu'on en savait déjà.
    const reasoning = (id: string) =>
      detected?.find((model) => model.id === id)?.reasoning ?? provider?.modelReasoning?.[id];
    send("save", {
      type: "saveApiProvider",
      provider: {
        ...connection,
        label: label.trim(),
        models: selected.map((id) => (reasoning(id) ? { id, reasoning: reasoning(id) } : id)),
      },
    });
  };
  const toggle = (id: string) =>
    setModels((selected.includes(id) ? selected.filter((other) => other !== id) : [...selected, id]).join(", "));

  const wanted = query.trim().toLowerCase();
  const matching = (detected ?? []).filter((model) => model.id.toLowerCase().includes(wanted)).slice(0, SHOWN_MODELS);

  return (
    <form
      className="api-form"
      aria-label={provider?.label ?? t("settings.api-add")}
      onSubmit={(event) => {
        event.preventDefault();
        if (complete && !waiting) save();
      }}
    >
      <Row title={t("settings.api-name")}>
        <Input
          autoFocus
          className="set-text"
          aria-label={t("settings.api-name")}
          placeholder={t("settings.api-label-ph")}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
        />
      </Row>
      <Row title={t("settings.api-url")}>
        <Input
          className="set-text"
          aria-label={t("settings.api-url")}
          placeholder="https://openrouter.ai/api/v1"
          spellCheck={false}
          value={baseURL}
          onChange={(event) => setBaseURL(event.target.value)}
        />
      </Row>
      <Row title={t("settings.api-protocol")}>
        <SegmentedControl
          label={t("settings.api-protocol")}
          value={protocol}
          onChange={(value) => setProtocol(value === "anthropic" ? "anthropic" : "openai")}
          options={[
            { value: "openai", label: "OpenAI", title: "/chat/completions" },
            { value: "anthropic", label: "Anthropic", title: "/v1/messages" },
          ]}
        />
      </Row>
      <Row title={t("settings.api-key")}>
        <Input
          type="password"
          autoComplete="off"
          className="set-text"
          aria-label={t("settings.api-key")}
          placeholder={provider?.keySet ? t("settings.api-key-ph") : undefined}
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
        />
      </Row>
      <Row title={t("settings.api-models")} desc={t("settings.api-models-ph")}>
        <Input
          className="set-text"
          aria-label={t("settings.api-models")}
          spellCheck={false}
          value={models}
          onChange={(event) => setModels(event.target.value)}
        />
        <Button disabled={!online || !address} loading={waiting === "detect"} onClick={detect}>
          {t("settings.api-detect")}
        </Button>
      </Row>
      {detected && (
        <div className="api-models">
          <SearchField
            aria-label={t("settings.api-filter-ph")}
            placeholder={t("settings.api-filter-ph")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="api-models-list">
            {matching.map((model) => (
              <label key={model.id} className="api-model">
                <Checkbox
                  checked={selected.includes(model.id)}
                  aria-label={model.label || model.id}
                  onCheckedChange={() => toggle(model.id)}
                >
                  <CheckboxIndicator />
                </Checkbox>
                <span className="api-model-id">{model.id}</span>
                {Boolean(model.reasoning) && <span className="api-model-note">{t("settings.api-reasoning")}</span>}
              </label>
            ))}
            {matching.length === 0 && <p className="api-models-none">{t("settings.api-no-match")}</p>}
          </div>
          <p className="api-models-count">
            {t("settings.api-detect-count", { total: detected.length, sel: selected.length })}
          </p>
        </div>
      )}
      {error && <InlineNotice tone="error">{error}</InlineNotice>}
      <div className="api-form-actions">
        <Button variant="ghost" onClick={onClose}>{t("action.cancel")}</Button>
        <Button type="submit" variant="primary" disabled={!online || !complete} loading={waiting === "save"}>
          {t("action.save")}
        </Button>
      </div>
    </form>
  );
}

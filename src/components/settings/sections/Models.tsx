// Section Modèles : ce que l'app sait des modèles (catalogue, favoris,
// fournisseurs à débloquer) et les réglages qui en dépendent.
//
// De haut en bas (spec §6.1/§6.2) :
//   1. Au lancement d'une conversation : fournisseur de départ, et ce qu'un
//      nouveau fil donnera.
//   2. Le catalogue : ModelsGrid, une ligne par modèle. L'effort par modèle,
//      le défaut et les favoris s'y règlent ; il n'y a pas d'autre liste des
//      mêmes modèles.
//   3. Les favoris, puis OpenCode (ses modèles et sa connexion).
//   4. Non disponibles : ce qui manque à chaque fournisseur, et le bouton qui
//      le règle.
//   5. Avancé : ordre du sélecteur, fournisseurs par API, modèles ajoutés à la
//      main, routes d'OpenCode.
//
// Le moteur (version, connexion) se lit dans General.tsx › Avancé.
import React, { useCallback, useEffect, useState } from "react";
import { confirm as tauriConfirm } from "@tauri-apps/plugin-dialog";
import { Advanced, Group, Row, Toggle } from "../primitives";
import type { ApiProviderRow, ProviderCatalogRow, SectionProps, SetupStatus } from "../shared";
import type { Settings } from "../../../lib/settings";
import { t } from "../../../lib/i18n";
import { effortName } from "../../../lib/effortOrder";
import { modelDisplayLabel } from "../../../lib/modelCatalog";
import { offeredProviders } from "../../../lib/providers";
import { buildModelRows, type ModelRow } from "../models/buildModelRows";
import { ModelsGrid } from "../models/ModelsGrid";
import { ApiProviderForm } from "../models/ApiProviderForm";
import { groupRoutes, type Route } from "../models/groupRoutes";
import { OpenCodeRouter } from "../models/OpenCodeRouter";
import { ArrowDownIcon, ArrowUpIcon } from "../../icons";
import { Button, IconButton, InlineNotice, Select } from "../../ui";
import { Input } from "../../shadcn/input";
import {
  OPENCODE_GO_LOGIN_COMMAND,
  OPENCODE_PROVIDER_LOGIN_COMMAND,
  agentStateLabel,
  installPlan,
  useSetupEnvironment,
  withResolvedBinary,
  type SetupCommandKind,
} from "../../../lib/setupEnvironment";
import { SetupCommandOutput, useSetupCommand } from "../../setup/SetupRows";

function normalizeApiProviderRows(value: unknown): ApiProviderRow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const row = entry as Record<string, unknown>;
    const models = Array.isArray(row.models)
      ? row.models.filter((model): model is string => typeof model === "string" && Boolean(model.trim()))
      : [];
    const baseURL = typeof row.baseURL === "string" ? row.baseURL : "";
    if (!baseURL || !models.length) return [];
    return [{
      id: String(row.id ?? ""),
      label: String(row.label ?? row.id ?? ""),
      baseURL,
      protocol: row.protocol === "anthropic" ? "anthropic" as const : "openai" as const,
      models,
      defaultModel: typeof row.defaultModel === "string" ? row.defaultModel : models[0],
      keySet: Boolean(row.keySet ?? row.hasApiKey),
      keyMissing: Boolean(row.keyMissing ?? !(row.keySet ?? row.hasApiKey)),
      apiKeyEnv: typeof row.apiKeyEnv === "string" ? row.apiKeyEnv : null,
      modelReasoning: row.modelReasoning && typeof row.modelReasoning === "object"
        ? row.modelReasoning as Record<string, unknown>
        : {},
    }];
  });
}

// Filtre textuel du tableau : appliqué ICI (pas dans ModelsGrid, qui reste
// présentationnel — voir son commentaire d'en-tête). Ne trie ni ne réordonne
// rien : un simple .filter() préserve la contiguïté par fournisseur que
// ModelsGrid suppose pour regrouper ses radios ARIA.
function filterModelRows(rows: ModelRow[], filter: string): ModelRow[] {
  const q = filter.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((row) =>
    row.label.toLowerCase().includes(q)
    || row.modelId.toLowerCase().includes(q)
    || row.providerLabel.toLowerCase().includes(q));
}

// Ordre du sélecteur : providerOrder d'abord, puis le reste dans l'ordre du
// catalogue. Un seul tri pour toute la page : le tableau, « Non disponibles »
// et « Ordre du sélecteur » montrent le même réglage.
function sortProvidersByOrder(provs: ProviderCatalogRow[], order: string[]): ProviderCatalogRow[] {
  return [...provs].sort((a, b) => {
    const ra = order.indexOf(a.id), rb = order.indexOf(b.id);
    return (ra === -1 ? order.length + provs.findIndex((x) => x.id === a.id) : ra)
      - (rb === -1 ? order.length + provs.findIndex((x) => x.id === b.id) : rb);
  });
}

// Passerelles + décompte de routes pour le SegmentedControl du routeur
// opencode : dérivé du catalogue BRUT de routes (jamais du résultat déjà
// filtré par `filterGroups`) — le sélecteur de passerelle doit toujours
// proposer TOUTES les passerelles connues, y compris celles que le filtre
// courant (recherche, autre passerelle) a fait disparaître du catalogue
// affiché en dessous. Ordre = première apparition dans `routes`, comme
// `groupRoutes` le fait déjà pour ses propres groupes.
function routeGateways(routes: Route[]): { id: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const route of routes) counts.set(route.gateway, (counts.get(route.gateway) ?? 0) + 1);
  return [...counts.entries()].map(([id, count]) => ({ id, count }));
}

export default function Models(p: SectionProps) {
  const save = (patch: Partial<Settings>) => { p.set(patch); p.onSaved(); };
  const s = p.s;
  const online = p.ws?.readyState === 1;
  const customModels = s.customModels ?? [];
  const modelEfforts = s.modelEfforts ?? {};
  const favoriteModels = s.favoriteModels ?? {};

  const [setup, setSetup] = useState<SetupStatus | null>(null);
  const [provs, setProvs] = useState<ProviderCatalogRow[] | null>(null);
  const [apiProvs, setApiProvs] = useState<ApiProviderRow[]>([]);
  // Formulaire ouvert : l'id du fournisseur modifié, "" pour un nouveau.
  const [apiForm, setApiForm] = useState<string | null>(null);
  const closeApiForm = useCallback(() => setApiForm(null), []);
  const [slugProv, setSlugProv] = useState<"claude" | "codex">("codex");
  const [slugText, setSlugText] = useState("");
  const [modelFilter, setModelFilter] = useState("");
  // Routes d'OpenCode : passerelle et recherche ne sont pas des réglages,
  // comme `modelFilter`, elles ne survivent pas à la page.
  const [routerGateway, setRouterGateway] = useState<string | null>(null);
  const [routerQuery, setRouterQuery] = useState("");
  // « Revérifier » (Non disponibles) : redétection des CLI d'agents installés
  // depuis le lancement. En attente jusqu'au prochain providerStatus, 10 s au plus.
  const [rechecking, setRechecking] = useState(false);
  const [opencodeScanning, setOpencodeScanning] = useState(false);
  const setupEnv = useSetupEnvironment();
  // Une seule commande à la fois ; sa sortie se pose sous la rangée qui l'a
  // demandée.
  const command = useSetupCommand("models");
  const [commandRow, setCommandRow] = useState("");
  const run = (id: string, text: string, kind: SetupCommandKind) => {
    setCommandRow(id);
    command.run(text, kind);
  };
  const outputUnder = (id: string) => commandRow === id && <SetupCommandOutput command={command} />;

  // Trois messages, en lecture seule. La détection des modèles d'un
  // fournisseur par API appartient à son formulaire.
  useEffect(() => {
    const ws = p.ws;
    if (!ws || ws.readyState !== 1) return;
    const onMessage = (event: MessageEvent) => {
      const m = JSON.parse(event.data);
      if (m.type === "providerStatus") {
        setRechecking(false);
        const ocRefreshing = Boolean(m.modelCatalogs?.opencode?.refreshing);
        setOpencodeScanning(ocRefreshing);
        const providers: ProviderCatalogRow[] = Array.isArray(m.providers) ? m.providers : [];
        setProvs(offeredProviders(providers).map((provider) => ({
          ...provider,
          models: Array.isArray(provider?.models) ? provider.models : [],
          efforts: Array.isArray(provider?.efforts) ? provider.efforts : [],
        })));
      }
      if (m.type === "setupStatus") setSetup(m.status ?? null);
      if (m.type === "apiProviders") setApiProvs(normalizeApiProviderRows(m.providers));
    };
    ws.addEventListener("message", onMessage);
    ws.send(JSON.stringify({ type: "providerStatus" }));
    ws.send(JSON.stringify({ type: "setupStatus" }));
    ws.send(JSON.stringify({ type: "apiProviders" }));
    return () => ws.removeEventListener("message", onMessage);
  }, [p.ws]);

  const provsOrdonnes = provs ? sortProvidersByOrder(provs, s.providerOrder ?? []) : null;
  const hiddenSet = new Set(s.hiddenProviders ?? []);

  // Dérivation pure (tâche 2) : catalogue + favoris + efforts + slugs +
  // défauts → une ligne par modèle, plus les fournisseurs sans rien à
  // montrer. Calculée sur `provsOrdonnes` NON filtré par hiddenSet — sinon
  // un fournisseur masqué ET bloqué (auth) disparaîtrait aussi de « Non
  // disponibles », avec lui son seul bouton de déblocage (mineur signalé en
  // revue). Seul le TABLEAU lui-même filtre les fournisseurs masqués,
  // quelques lignes plus bas.
  const { rows, unavailable } = buildModelRows(provsOrdonnes, s);

  const setupOf = (id: string) => setup?.providers.find((provider) => provider.id === id) ?? null;
  /** Ce qui manque à un fournisseur, en toutes lettres ; null : rien. */
  const missing = (row: ProviderCatalogRow): string | null => {
    // La liste des fournisseurs par API suit chaque enregistrement ;
    // setupStatus, lui, date de l'ouverture de la page.
    const withoutKey = apiProvs.some((provider) => provider.id === row.id && provider.keyMissing);
    const auth = row.kind === "api" ? (withoutKey ? "missing_key" : "ready") : setupOf(row.id)?.auth;
    if (auth && auth !== "ready") return agentStateLabel(auth);
    return row.ok ? null : agentStateLabel(row.kind === "api" ? "missing_key" : "not_installed");
  };
  // `buildModelRows` ne connaît que `ok` (catalogue), pas la connexion
  // (setupStatus, autre message). Un agent installé mais déconnecté garde un
  // catalogue statique (send.rs) : sans ce croisement il passait pour prêt, et
  // aucun bouton de connexion n'existait pour lui. OpenCode fait exception :
  // il n'annonce que les routes ouvertes ici, les gratuites comprises, donc
  // son catalogue suffit, connecté ou pas.
  const blocked = new Map((provs ?? []).flatMap((row) => {
    const reason = row.ok && row.id === "opencode" ? null : missing(row);
    return reason ? [[row.id, reason] as const] : [];
  }));
  const rowsAvecAuth: ModelRow[] = rows.map((row) => {
    const reason = blocked.get(row.provider);
    return reason ? { ...row, status: "absent", reason } : row;
  });
  // Le TABLEAU, lui, respecte hiddenProviders (démasquer se fait depuis
  // Avancé → Ordre du sélecteur, pas depuis ici).
  const filteredRows = filterModelRows(rowsAvecAuth.filter((row) => !hiddenSet.has(row.provider)), modelFilter);

  // « Non disponibles » : les fournisseurs sans aucun modèle, et ceux qui en
  // montrent sans pouvoir s'en servir. Le tableau dit ce qu'ils proposeraient,
  // cette liste porte le bouton qui les débloque. Les fournisseurs masqués y
  // restent, volontairement (voir `provsOrdonnes`).
  const sansModele = new Set(unavailable.map((row) => row.id));
  const nonDisponibles = [
    ...unavailable,
    ...(provsOrdonnes ?? []).filter((row) => blocked.has(row.id) && !sansModele.has(row.id)),
  ];

  function refreshCatalog() {
    if (p.ws?.readyState !== 1) return;
    p.ws.send(JSON.stringify({ type: "providerStatus", refresh: true }));
    p.ws.send(JSON.stringify({ type: "setupStatus" }));
    p.ws.send(JSON.stringify({ type: "apiProviders" }));
  }

  function scanOpenCodeModels() {
    if (p.ws?.readyState !== 1) return;
    setOpencodeScanning(true);
    p.ws.send(JSON.stringify({ type: "providerStatus", refresh: true, provider: "opencode" }));
  }

  // Le serveur rescanne le PATH puis répond providerStatus + setupStatus, que
  // l'abonnement ci-dessus consomme déjà.
  function recheckProviders() {
    if (rechecking || p.ws?.readyState !== 1) return;
    p.ws.send(JSON.stringify({ type: "refreshProviders" }));
    setRechecking(true);
  }

  useEffect(() => {
    if (!rechecking) return;
    const timer = window.setTimeout(() => setRechecking(false), 10_000);
    return () => window.clearTimeout(timer);
  }, [rechecking]);

  function moveProvider(id: string, step: -1 | 1) {
    const ids = (provsOrdonnes ?? []).map((row) => row.id);
    const from = ids.indexOf(id);
    const to = from + step;
    if (to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    save({ providerOrder: ids });
  }

  function addSlug() {
    const id = slugText.trim();
    if (!id) return;
    save({ customModels: [...customModels, { provider: slugProv, id }] });
    setSlugText("");
  }

  async function deleteApiProvider(provider: ApiProviderRow) {
    const ok = await tauriConfirm(
      t("settings.api-delete-confirm", { id: provider.label || provider.id }), { kind: "warning" },
    ).catch(() => false);
    if (ok && p.ws?.readyState === 1) p.ws.send(JSON.stringify({ type: "deleteApiProvider", id: provider.id }));
  }

  function handleSetDefault(row: ModelRow) {
    save({ defaultModel: { ...s.defaultModel, [row.provider]: row.modelId } });
  }

  function handleToggleFavorite(row: ModelRow) {
    const current = favoriteModels[row.provider] ?? [];
    const next = row.isFavorite
      ? current.filter((id) => id !== row.modelId)
      : [...current, row.modelId];
    save({ favoriteModels: { ...favoriteModels, [row.provider]: next } });
  }

  function handleSetEffort(row: ModelRow, effort: string) {
    const key = `${row.provider}:${row.modelId}`;
    const next = { ...modelEfforts };
    if (effort) next[key] = effort;
    else delete next[key];
    save({ modelEfforts: next });
  }

  // Routeur opencode (spec §7.2, tâche 5) : n'existe que si le catalogue
  // contient une entrée "opencode" avec des routes à montrer — un outil de
  // curation vide n'a rien à curer. `favoriteModels.opencode` PORTE
  // l'épinglage : les identifiants routés (ex. `openrouter/deepseek/
  // deepseek-v4:free`) sont directement les `modelId` de ce fournisseur,
  // même forme que pour n'importe quel autre (voir handleToggleFavorite
  // ci-dessus) — aucun champ dédié à inventer.
  const opencodeProvider = (provs ?? []).find((row) => row.id === "opencode") ?? null;
  const connectOpenCode = (text: string) =>
    run("opencode-login", withResolvedBinary(text, setupOf("opencode")?.binPath), "login");
  const opencodeRoutes: Route[] = opencodeProvider?.routes ?? [];
  const showOpenCodeRouter = opencodeRoutes.length > 0;
  const pinnedRouteIds = favoriteModels.opencode ?? [];
  // `groupRoutes` prend TOUT le catalogue, jamais un sous-ensemble déjà
  // filtré : voir le commentaire d'en-tête d'OpenCodeRouter.tsx — le
  // composant recalcule lui-même `filterGroups` en interne, précisément pour
  // garder une route épinglée visible même hors du filtre courant. Comme
  // pour `rows`/`filteredRows` plus haut dans ce fichier, pas de useMemo :
  // cette page recalcule déjà tout à chaque rendu, une seconde règle de
  // mémoïsation locale ajouterait une dépendance à garder synchrone sans
  // bénéfice mesuré.
  const openCodeGroups = groupRoutes(opencodeRoutes, pinnedRouteIds);
  const openCodeGateways = routeGateways(opencodeRoutes);

  function handleToggleRoutePin(route: Route) {
    const current = favoriteModels.opencode ?? [];
    const next = current.includes(route.id)
      ? current.filter((id) => id !== route.id)
      : [...current, route.id];
    save({ favoriteModels: { ...favoriteModels, opencode: next } });
  }

  // Rangée récapitulative « Conversation neuve » (spec §6.1) : ce que
  // donnera concrètement un nouveau fil, dérivé en lecture seule des mêmes
  // réglages que le reste de la page — jamais un état local dupliqué.
  const activeProviderRow = provs?.find((row) => row.id === s.defaultProvider) ?? null;
  const activeModelId = s.defaultModel[s.defaultProvider] || activeProviderRow?.defaultModel || "";
  const activeModelLabel = activeModelId
    ? modelDisplayLabel(s.defaultProvider, activeModelId, activeProviderRow?.modelLabels)
    : t("settings.checking");
  // L'effort par modèle (colonne Effort du tableau) prime sur l'effort par
  // défaut du fournisseur — même règle que l'ancien Settings.tsx:820-844.
  const perModelEffort = modelEfforts[`${s.defaultProvider}:${activeModelId}`];
  const activeEffort = perModelEffort || s.defaultEffort[s.defaultProvider] || "";
  const permissionLabels: Record<string, string> = {
    bypassPermissions: t("permission.full"),
    acceptEdits: t("permission.accept-edits"),
    default: t("action.ask-default"),
    plan: t("permission.plan"),
  };
  const providerLabelFor = (id: string) =>
    id === "claude" ? "Claude" : id === "codex" ? "Codex" : id === "opencode" ? "OpenCode"
      : provs?.find((row) => row.id === id)?.label ?? id;
  const defaultProviderOptions = [
    { value: "claude", label: "Claude" },
    { value: "codex", label: "Codex" },
    { value: "opencode", label: "OpenCode" },
    ...(!["claude", "codex", "opencode"].includes(s.defaultProvider)
      ? [{ value: s.defaultProvider, label: providerLabelFor(s.defaultProvider) }]
      : []),
  ];
  const favoriteRows = rowsAvecAuth.filter((row) => row.isFavorite);

  return (
    <>
      <h1>{t("settings.models")}</h1>
      <p className="set-sub">{t("settings.models-sub")}</p>

      <h2>{t("settings.models-startup")}</h2>
      <Group>
        <Row title={t("settings.default-provider")} desc={t("settings.default-provider-desc")}>
          <Select
            title={t("settings.default-provider")}
            value={s.defaultProvider}
            onChange={(value) => save({ defaultProvider: value })}
            options={defaultProviderOptions}
          />
        </Row>
        {/* Lecture seule : ce qu'un nouveau fil donnera avec ces réglages. */}
        <Row
          title={t("settings.models-new-thread")}
          desc={[
            providerLabelFor(s.defaultProvider),
            activeModelLabel,
            activeEffort
              ? t("settings.models-effort-named", { effort: effortName(activeEffort) })
              : t("settings.models-effort-default"),
            permissionLabels[s.defaultPermissionMode] ?? s.defaultPermissionMode,
          ].join(" · ")}
        />
      </Group>

      {!online && (
        <InlineNotice tone="warning" className="set-notice">
          {t("settings.sidecar-disconnected-notice")}
        </InlineNotice>
      )}

      {/* « Actualiser » : rien ne pousse un nouveau catalogue après le montage,
          par exemple quand une connexion vient de réussir. */}
      <div className="set-headline">
        <h2>{t("settings.models-table")}</h2>
        <span className="set-headline-actions">
          <Button variant="ghost" className="set-btn quiet" disabled={!online} onClick={refreshCatalog}>
            {t("action.refresh")}
          </Button>
        </span>
      </div>
      <p className="set-sub">{t("settings.model-effort-sub")}</p>
      {provs === null ? (
        <p className="set-empty">{t("settings.checking")}</p>
      ) : (
        <ModelsGrid
          rows={filteredRows}
          onSetDefault={handleSetDefault}
          onToggleFavorite={handleToggleFavorite}
          onSetEffort={handleSetEffort}
          filter={modelFilter}
          onFilterChange={setModelFilter}
          compact={p.narrow ?? false}
        />
      )}

      {provs !== null && (
        <>
          <h2>{t("settings.favorites-title")}</h2>
          <p className="set-sub">
            {t(favoriteRows.length > 0 ? "settings.favorites-sub" : "settings.favorites-empty")}
          </p>
          {favoriteRows.length > 0 && (
            <Group>
              {favoriteRows.map((row) => (
                <Row key={row.key} title={row.label} desc={providerLabelFor(row.provider)} detail={row.modelId}>
                  <Button variant="ghost" className="set-btn quiet" onClick={() => handleToggleFavorite(row)}>
                    {t("action.remove")}
                  </Button>
                </Row>
              ))}
            </Group>
          )}
        </>
      )}

      {opencodeProvider?.ok && (
        <Group label="OpenCode">
          <Row title={t("settings.opencode-actions-title")} desc={t("settings.opencode-actions-desc")}>
            <Button disabled={opencodeScanning || !online} onClick={scanOpenCodeModels}>
              {t(opencodeScanning ? "settings.opencode-router.scanning" : "settings.opencode-router.scan-models")}
            </Button>
          </Row>
          <Row title={t("settings.opencode-login-title")} desc={t("settings.opencode-login-desc")}>
            <Button onClick={() => connectOpenCode(OPENCODE_GO_LOGIN_COMMAND)}>
              {t("setup.connect-opencode-go")}
            </Button>
            <Button onClick={() => connectOpenCode(OPENCODE_PROVIDER_LOGIN_COMMAND)}>
              {t("setup.add-provider")}
            </Button>
          </Row>
          {outputUnder("opencode-login")}
        </Group>
      )}

      {nonDisponibles.length > 0 && (
        <>
          <div className="set-headline">
            <h2>{t("settings.models-unavailable")}</h2>
            <span className="set-headline-actions">
              <Button
                variant="ghost"
                className="set-btn quiet"
                title={t("settings.providers-recheck-title")}
                disabled={rechecking || !online}
                onClick={recheckProviders}
              >
                {t(rechecking ? "settings.checking" : "settings.providers-recheck")}
              </Button>
            </span>
          </div>
          <Group>
            {nonDisponibles.map((row) => {
              const su = setupOf(row.id);
              const install = su && (!su.installed || su.auth === "not_installed") ? su.installCommand : null;
              const plan = install ? installPlan(install, setupEnv.tools) : null;
              // Juste après une installation, le dossier du binaire n'est pas
              // forcément dans le PATH : la commande part avec son chemin.
              const login = (text: string) => run(row.id, withResolvedBinary(text, su?.binPath), "login");
              return (
                <React.Fragment key={row.id}>
                  <Row
                    title={row.label}
                    desc={missing(row) ?? t("settings.models-grid.empty-title")}
                    detail={su?.binPath ?? undefined}
                  >
                    {su?.version && <span className="setup-version">{su.version}</span>}
                    {plan && (
                      <Button onClick={() => run(row.id, plan.command, "install")}>
                        {t(plan.homebrewFirst ? "setup.install-homebrew-first" : "setup.install")}
                      </Button>
                    )}
                    {row.id === "opencode" && su?.auth === "login_needed" && (
                      <Button onClick={() => login(OPENCODE_GO_LOGIN_COMMAND)}>
                        {t("setup.connect-opencode-go")}
                      </Button>
                    )}
                    {su?.auth === "login_needed" && su.loginCommand && (
                      <Button onClick={() => login(su.loginCommand!)}>
                        {t("setup.sign-in")}
                      </Button>
                    )}
                  </Row>
                  {outputUnder(row.id)}
                </React.Fragment>
              );
            })}
          </Group>
        </>
      )}

      <Advanced count={showOpenCodeRouter ? 4 : 3}>
        {provsOrdonnes === null ? (
          <p className="set-empty">{t("settings.checking")}</p>
        ) : (
          // Les fournisseurs masqués y sont : c'est ici qu'on les remontre.
          <Group label={t("settings.models-picker-order")} desc={t("settings.providers-visibility-sub")}>
            {provsOrdonnes.map((row, index) => (
              <Row
                key={row.id}
                title={row.label}
                desc={missing(row) ?? t("settings.api-models-count", { n: row.models?.length ?? 0 })}
              >
                <IconButton
                  size="s"
                  className="set-btn quiet"
                  disabled={index === 0}
                  label={t("settings.provider-up")}
                  onClick={() => moveProvider(row.id, -1)}
                ><ArrowUpIcon size={12} /></IconButton>
                <IconButton
                  size="s"
                  className="set-btn quiet"
                  disabled={index === provsOrdonnes.length - 1}
                  label={t("settings.provider-down")}
                  onClick={() => moveProvider(row.id, 1)}
                ><ArrowDownIcon size={12} /></IconButton>
                <Toggle label={row.label} checked={!hiddenSet.has(row.id)} onChange={(shown) => {
                  const next = new Set(hiddenSet);
                  if (shown) next.delete(row.id); else next.add(row.id);
                  save({ hiddenProviders: [...next] });
                }} />
              </Row>
            ))}
          </Group>
        )}

        <Group label={t("settings.api-providers")}>
          {apiProvs.map((provider) => (apiForm === provider.id ? (
            <ApiProviderForm key={provider.id} ws={p.ws} provider={provider} onClose={closeApiForm} />
          ) : (
            <Row
              key={provider.id}
              title={provider.label}
              desc={[
                provider.protocol === "anthropic" ? "Anthropic" : "OpenAI",
                t("settings.api-models-count", { n: provider.models.length }),
                provider.keyMissing && agentStateLabel("missing_key"),
              ].filter(Boolean).join(" · ")}
              detail={provider.baseURL}
            >
              <Button variant="ghost" className="set-btn quiet" onClick={() => setApiForm(provider.id)}>
                {t("action.edit")}
              </Button>
              <Button variant="ghost" className="set-btn quiet set-destructive" onClick={() => void deleteApiProvider(provider)}>
                {t("action.delete")}
              </Button>
            </Row>
          )))}
          {apiForm === "" ? (
            <ApiProviderForm ws={p.ws} provider={null} onClose={closeApiForm} />
          ) : (
            <Row title={t("settings.api-add")} desc={t("settings.api-add-desc")}>
              <Button onClick={() => setApiForm("")}>{t("action.add")}</Button>
            </Row>
          )}
        </Group>

        <Group label={t("settings.models-slug-group")}>
          <Row title={t("settings.slug-add")} desc={t("settings.slug-add-desc")}>
            <Select
              title={t("settings.slug-add")}
              value={slugProv}
              onChange={(value) => setSlugProv(value as "claude" | "codex")}
              options={[
                { value: "claude", label: "Claude" },
                { value: "codex", label: "Codex" },
              ]}
            />
            <Input
              className="set-text"
              aria-label={t("settings.slug-add")}
              placeholder={t("settings.slug-placeholder")}
              value={slugText}
              onChange={(event) => setSlugText(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") addSlug(); }}
            />
            <Button disabled={!slugText.trim()} onClick={addSlug}>{t("action.add")}</Button>
          </Row>
          {customModels.map((model, index) => (
            <Row key={`${model.provider}:${model.id}:${index}`} title={model.id} desc={providerLabelFor(model.provider)}>
              <Button
                variant="ghost"
                className="set-btn quiet set-destructive"
                onClick={() => save({ customModels: customModels.filter((_, other) => other !== index) })}
              >
                {t("action.remove")}
              </Button>
            </Row>
          ))}
        </Group>

        {/* Outil de curation, pas la vue quotidienne : seulement si OpenCode
            publie des routes. `groups` part NON filtré (voir `openCodeGroups`)
            pour garder les épinglées visibles hors filtre. */}
        {showOpenCodeRouter && (
          <Group label={t("settings.opencode-router.section-title")} desc={t("settings.opencode-router.section-desc")}>
            <OpenCodeRouter
              groups={openCodeGroups}
              gateways={openCodeGateways}
              activeGateway={routerGateway}
              query={routerQuery}
              onGatewayChange={setRouterGateway}
              onQueryChange={setRouterQuery}
              onTogglePin={handleToggleRoutePin}
              pinned={pinnedRouteIds}
            />
          </Group>
        )}
      </Advanced>
    </>
  );
}

// Section Modèles (lot B1, tâche 4) : câblage du tableau dense sur la
// dérivation pure `buildModelRows` (tâche 2) et le composant présentationnel
// `ModelsGrid` (tâche 3). Cette tâche solde aussi la dette du lot 1 : les
// groupes ex-« setup » et ex-« providers » listaient le MÊME ensemble de
// fournisseurs l'un sous l'autre (statut d'installation d'un côté, ordre du
// picker de l'autre) — un fournisseur n'apparaît désormais qu'une fois dans
// la page, dans le tableau (prêt) ou dans « Non disponibles » (absent).
//
// Le vieux bloc « effort par modèle » (Settings.tsx:820-844, une liste plate
// CLAUDE_MODELS + providerModels + customModels) disparaît aussi : c'est la
// colonne Effort du tableau qui porte ce réglage maintenant, ligne par ligne
// — le garder aurait recréé une troisième liste des mêmes modèles. Même sort
// pour le bloc de recherche/favoris réservé à opencode (Settings.tsx:1053-
// 1117) : la recherche et les favoris de ModelsGrid couvrent déjà TOUS les
// fournisseurs (spec §6.2).
//
// Structure de page (spec §6.1/§6.2, dans cet ordre) :
//   1. Au lancement d'une conversation — fournisseur de départ (segmenté) +
//      rangée récapitulative en lecture seule.
//   2. Le tableau — ModelsGrid.
//   3. Non disponibles — fournisseurs sans aucun modèle exploitable.
//   4. Avancé — ordre du sélecteur, fournisseurs API, slugs personnalisés.
//
// Le bloc « Runtime » (Node/sidecar) de l'ancienne section setup n'a PAS sa
// place ici : ce ne sont ni des fournisseurs ni des modèles, et la
// structure à 4 blocs ci-dessus ne lui laisse nulle part où aller. Sur
// consigne du coordinateur (revue de cette tâche), il est restauré dans
// General.tsx → Avancé, fusionné avec la rangée Sidecar qui y existait déjà
// (même connexion, pas deux badges d'état pour la même chose). L'action
// « copier le diagnostic » de l'ancienne section, elle, reste abandonnée
// (aucune nouvelle destination évidente) — mais PAS « actualiser » : une
// action « Recharger » est restaurée en tête du bloc 2 ci-dessous (correction
// de revue, importants), sans quoi rien ne pousse un nouveau providerStatus
// après le montage (ex. après un `grok login` réussi).
import React, { useEffect, useState } from "react";
import { confirm as tauriConfirm } from "@tauri-apps/plugin-dialog";
import { Advanced, Group, Row, Toggle } from "../primitives";
import type { ApiProviderRow, ProviderCatalogRow, SectionProps, SetupStatus } from "../shared";
import type { Settings } from "../../../lib/settings";
import { t } from "../../../lib/i18n";
import { modelDisplayLabel } from "../../../lib/modelCatalog";
import { buildModelRows, type ModelRow } from "../models/buildModelRows";
import { ModelsGrid } from "../models/ModelsGrid";
import { groupRoutes, type Route } from "../models/groupRoutes";
import { OpenCodeRouter } from "../models/OpenCodeRouter";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, ProviderIcon } from "../../icons";
import { Button, IconButton, InlineNotice, Select, SegmentedControl, StatusBadge } from "../../ui";
import { Checkbox, CheckboxIndicator } from "../../shadcn/checkbox";
import { Field, FieldGroup, FieldLabel } from "../../shadcn/field";
import { Input } from "../../shadcn/input";
import {
  OPENCODE_GO_LOGIN_COMMAND,
  OPENCODE_PROVIDER_LOGIN_COMMAND,
  installPlan,
  runSetupCommand,
  useSetupEnvironment,
  withResolvedBinary,
  type SetupCommandKind,
} from "../../../lib/setupEnvironment";
import { wsReady } from "../../../lib/wsBus";
import { SetupCommandFallback, SetupInlineTerminal } from "../../setup/SetupRows";

// Copié tel quel de Settings.tsx:85-109 — seul consommateur restant.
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
      apiKeyEnv: typeof row.apiKeyEnv === "string" ? row.apiKeyEnv : null,
      modelReasoning: row.modelReasoning && typeof row.modelReasoning === "object"
        ? row.modelReasoning as Record<string, unknown>
        : {},
    }];
  });
}

// SetupStatus/SetupProvider (message setupStatus) vivent dans shared.ts —
// General.tsx les consomme aussi (Runtime/Sidecar, repli Avancé) depuis la
// correction de revue de cette tâche. Ici, seul consommateur restant :
// enrichir les lignes « Non disponibles » avec le détail d'auth (login
// requis, commande de terminal…) que le catalogue providerStatus n'expose
// pas (voir buildModelRows.ts, commentaire d'en-tête).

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

// Ordre du picker : providerOrder d'abord, puis le reste dans l'ordre du
// catalogue. Extrait en fonction pure (correction de revue, importants) :
// avant, seul le bloc « ordre du sélecteur » d'Avancé appliquait ce tri —
// le tableau lisait `provs` brut, donc les deux blocs de LA MÊME PAGE
// donnaient un ordre différent pour LE MÊME réglage. Une seule fonction,
// deux appelants.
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
  const customModels = s.customModels ?? [];
  const modelEfforts = s.modelEfforts ?? {};
  const favoriteModels = s.favoriteModels ?? {};

  // État local déménagé de Settings.tsx : setup (auth des fournisseurs
  // absents), provs (catalogue vivant, source de buildModelRows) +
  // apiProvs/apiForm/apiModels* (fournisseurs API), slug* (ajout de slug).
  const [setup, setSetup] = useState<SetupStatus | null>(null);
  const [provs, setProvs] = useState<ProviderCatalogRow[] | null>(null);
  const [apiProvs, setApiProvs] = useState<ApiProviderRow[]>([]);
  const [apiForm, setApiForm] = useState<{
    id: string; label: string; baseURL: string; protocol: "openai" | "anthropic";
    apiKey: string; models: string; modelMetadata?: Record<string, { label?: string; reasoning?: any }>;
  } | null>(null);
  const [apiModels, setApiModels] = useState<{ id: string; label: string; reasoning?: any }[] | null>(null);
  const [apiModelsError, setApiModelsError] = useState("");
  const [apiModelsBusy, setApiModelsBusy] = useState(false);
  const [apiModelsQuery, setApiModelsQuery] = useState("");
  const [slugProv, setSlugProv] = useState<"claude" | "codex">("codex");
  const [slugText, setSlugText] = useState("");
  const [modelFilter, setModelFilter] = useState("");
  // État du routeur opencode (repli Avancé, tâche 5) : passerelle active et
  // recherche, LOCAUX à cette page — comme `modelFilter` ci-dessus, jamais
  // persistés dans Settings (ce ne sont pas des réglages, juste l'état de
  // navigation d'un outil de curation).
  const [routerGateway, setRouterGateway] = useState<string | null>(null);
  const [routerQuery, setRouterQuery] = useState("");
  // « Revérifier » (Non disponibles) : redétection des CLI d'agents installés
  // depuis le lancement. En attente jusqu'au prochain providerStatus, 10 s au plus.
  const [rechecking, setRechecking] = useState(false);
  const [opencodeScanning, setOpencodeScanning] = useState(false);
  // Connexion/installation sans terminal de projet : terminal PTY en ligne si
  // le bus WS est actif, sinon commande affichée à copier.
  const [loginFallback, setLoginFallback] = useState<{ id: string; command: string } | null>(null);
  const [inlineTerm, setInlineTerm] = useState<{ id: string; command: string; nonce: number } | null>(null);
  const setupEnv = useSetupEnvironment();

  function triggerRowCommand(id: string, command: string, kind: SetupCommandKind) {
    const ran = runSetupCommand(command, { kind, origin: "models" });
    if (ran === "terminal") {
      setLoginFallback(null);
      setInlineTerm(null);
      return;
    }
    if (wsReady()) {
      setLoginFallback(null);
      setInlineTerm((prev) => ({ id, command, nonce: (prev?.nonce ?? 0) + 1 }));
      return;
    }
    setInlineTerm(null);
    setLoginFallback({ id, command });
  }

  function authLabel(auth: string) {
    const labels: Record<string, string> = {
      ready: t("settings.setup-auth-ready"),
      missing_key: t("settings.setup-auth-key"),
      login_needed: t("settings.setup-auth-login"),
      login_or_models_needed: t("settings.setup-auth-login-models"),
      check_provider_config: t("settings.setup-auth-provider-config"),
      not_installed: t("settings.setup-auth-not-installed"),
      unknown: t("settings.setup-auth-unknown"),
      // états de la sonde Kimi (plan 046 étape 10)
      version_unsupported: t("settings.setup-auth-version-unsupported"),
      model_config_needed: t("settings.setup-auth-model-config"),
      protocol_error: t("settings.setup-auth-protocol-error"),
    };
    return labels[auth] ?? auth;
  }

  function authClass(auth: string): "success" | "warning" | "error" {
    if (auth === "ready") return "success";
    if (
      auth === "check_provider_config" ||
      auth === "unknown" ||
      auth === "model_config_needed" ||
      auth === "version_unsupported"
    )
      return "warning";
    return "error";
  }

  // Abonnement WebSocket (inchangé) : cette section n'écoute que ses propres
  // types de message (providerStatus, setupStatus, apiProviders,
  // listApiModels). providerStatus est aussi écouté par General.tsx — sans
  // effet de bord, chaque section ne fait que dériver son propre état local
  // en lecture seule.
  useEffect(() => {
    const ws = p.ws;
    if (!ws || ws.readyState !== 1) return;
    const onMessage = (event: MessageEvent) => {
      const m = JSON.parse(event.data);
      if (m.type === "providerStatus") {
        setRechecking(false);
        const ocRefreshing = Boolean(m.modelCatalogs?.opencode?.refreshing);
        setOpencodeScanning(ocRefreshing);
        const providers = Array.isArray(m.providers) ? m.providers : [];
        setProvs(providers.map((provider: ProviderCatalogRow) => ({
          ...provider,
          models: Array.isArray(provider?.models) ? provider.models : [],
          efforts: Array.isArray(provider?.efforts) ? provider.efforts : [],
        })));
      }
      if (m.type === "setupStatus") setSetup(m.status ?? null);
      if (m.type === "apiProviders") setApiProvs(normalizeApiProviderRows(m.providers));
      if (m.type === "apiModels") {
        setApiModelsBusy(false);
        setApiModels(m.models ?? null);
        setApiModelsError(m.error ?? "");
      }
    };
    ws.addEventListener("message", onMessage);
    ws.send(JSON.stringify({ type: "providerStatus" }));
    ws.send(JSON.stringify({ type: "setupStatus" }));
    ws.send(JSON.stringify({ type: "apiProviders" }));
    return () => ws.removeEventListener("message", onMessage);
  }, [p.ws]);

  // Ordre du tableau ET de « Non disponibles » : celui réglé dans Avancé →
  // Ordre du sélecteur (correction de revue, importants : deux vues
  // contradictoires du même réglage sur la même page).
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

  // Correction de revue (C2) : `buildModelRows` ne connaît que `ok`
  // (catalogue providerStatus) — pas l'authentification (message
  // setupStatus, canal séparé, voir buildModelRows.ts). Un fournisseur
  // installé (`ok: true`) peut retomber sur un catalogue statique
  // (send.rs:1541) alors qu'il n'est PAS authentifié (auth ≠ "ready") :
  // sans ce croisement, sa ligne s'affichait « Prêt » dans le tableau, et
  // comme buildModelRows ne le classait pas non plus dans `unavailable`
  // (il A des modèles), aucun bouton « Se connecter » n'était accessible
  // nulle part dans l'app pour lui.
  const authByProvider = new Map((setup?.providers ?? []).map((sp) => [sp.id, sp.auth]));
  const rowsAvecAuth: ModelRow[] = rows.map((row) => {
    // OpenCode n'expose via `opencode models` que les routes effectivement
    // accessibles (modèles Zen gratuits inclus, même avec 0 clé payante).
    if (row.provider === "opencode" && row.status === "ready") {
      return row;
    }
    const auth = authByProvider.get(row.provider);
    if (row.status === "ready" && auth && auth !== "ready") {
      return { ...row, status: "absent" };
    }
    return row;
  });
  // Le TABLEAU, lui, respecte hiddenProviders (démasquer se fait depuis
  // Avancé → Ordre du sélecteur, pas depuis ici).
  const filteredRows = filterModelRows(rowsAvecAuth.filter((row) => !hiddenSet.has(row.provider)), modelFilter);

  // « Non disponibles » : union de `unavailable` (buildModelRows — zéro
  // modèle) ET des fournisseurs qui ONT des modèles mais dont la ligne est
  // passée « absent » (ok:false d'origine, OU croisement d'auth ci-dessus).
  // Un fournisseur peut avoir des modèles ET être inutilisable (C2) : il
  // reste visible dans le tableau (pour qu'on voie CE qu'il proposerait),
  // et gagne aussi une entrée ici pour porter l'action qui débloque —
  // deux vues avec un rôle distinct (parcourir vs. agir), pas la double
  // liste « installé/détecté » du lot 1 qui listait TOUJOURS tous les
  // fournisseurs des deux côtés. Non filtré par hiddenSet, volontairement
  // (voir commentaire sur `provsOrdonnes` plus haut).
  const unavailableIds = new Set(unavailable.map((row) => row.id));
  const bloques = new Set(rowsAvecAuth.filter((row) => row.status === "absent").map((row) => row.provider));
  const nonDisponibles = [
    ...unavailable,
    ...(provsOrdonnes ?? []).filter((row) => bloques.has(row.id) && !unavailableIds.has(row.id)),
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
    id === "claude" ? "Claude" : id === "codex" ? "Codex" : id === "opencode" ? "OpenCode" : id;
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

      {/* Bloc 1 : Au lancement d'une conversation (spec §6.1). */}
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
        <Row
          title={t("settings.models-new-thread")}
          desc={t("settings.models-new-thread-desc", {
            provider: providerLabelFor(s.defaultProvider),
            model: activeModelLabel,
            effort: activeEffort || t("common.provider-default"),
            permission: permissionLabels[s.defaultPermissionMode] ?? s.defaultPermissionMode,
          })}
        >
          {/* Lecture seule, dérivée (spec §6.1) : aucun contrôle, seule la
              description de la rangée porte l'information. */}
          <></>
        </Row>
      </Group>

      {p.ws?.readyState !== 1 && (
        <InlineNotice tone="warning" className="set-notice">
          {t("settings.sidecar-disconnected-notice")}
        </InlineNotice>
      )}

      {/* Bloc 2 : le tableau dense (spec §6.2, tâche 3). En-tête avec action
          d'actualisation (correction de revue, importants) : sans elle,
          aucun moyen de constater un `grok login` réussi sans quitter la
          section et y revenir — rien ne pousse un nouveau providerStatus
          après le montage. */}
      <div className="set-headline">
        <h2>{t("settings.models-table")}</h2>
        <span className="set-headline-actions">
          <Button
            variant="ghost"
            className="set-btn quiet"
            disabled={p.ws?.readyState !== 1}
            onClick={refreshCatalog}
          >
            {t("action.refresh")}
          </Button>
        </span>
      </div>
      {/* Explication de priorité de l'effort (correction de revue,
          importants) : le comportement (l'effort PAR MODÈLE, colonne
          Effort, prime sur l'effort par défaut du fournisseur) n'a pas
          changé depuis l'ancien Settings.tsx:820-844 — seule l'explication
          avait disparu avec la liste plate qui la portait. */}
      <p className="set-sub">{t("settings.model-effort-sub")}</p>
      {provs === null ? (
        // Un seul message à la fois : avant, « Vérification… » et le vide
        // générique de ModelsGrid (rows=[] tant que provs est null)
        // s'affichaient TOUS LES DEUX — correction de revue, importants.
        //
        // Mineur signalé en revue, laissé tel quel : tant que `provs` n'est
        // pas arrivé, AUCUN defaultModel[provider] n'est réglable — même
        // celui de Claude, qui restait pourtant réglable hors ligne avant
        // C3 via la liste statique CLAUDE_MODELS de l'ex-Select General.tsx
        // (supprimé, doublon du marqueur radio de cette table — voir
        // GeneralModelsDefaults.test.tsx). Remettre une liste statique de
        // secours ici recréerait exactement la duplication que C3 a retirée
        // ; le réglage existant (dans `s.defaultModel.claude`) n'est pas
        // perdu, juste temporairement non modifiable tant que le sidecar
        // n'a pas répondu.
        <p className="set-empty">{t("settings.checking")}</p>
      ) : (
        <ModelsGrid
          rows={filteredRows}
          onSetDefault={handleSetDefault}
          onToggleFavorite={handleToggleFavorite}
          onSetEffort={handleSetEffort}
          filter={modelFilter}
          onFilterChange={setModelFilter}
          // Seuil de la feuille modale, calculé UNE fois par la coquille
          // (SettingsPage) — voir SectionProps.narrow. Pas de second
          // ResizeObserver ici (tâche 5).
          compact={p.narrow ?? false}
        />
      )}

      {/* Bloc 2b : Modèles favoris + passerelles OpenCode accessibles directement en bas du catalogue */}
      {provs !== null && (
        <>
          <h2>{t("settings.favorites-title")}</h2>
          <p className="set-sub">{t("settings.favorites-sub")}</p>
          <Group>
            {favoriteRows.length > 0 ? (
              favoriteRows.map((fav) => (
                <Row
                  key={`fav-${fav.key}`}
                  title={fav.label}
                  desc={`${providerLabelFor(fav.provider)} · ${fav.modelId}`}
                >
                  <ProviderIcon provider={fav.provider} size={13} />
                  <Button
                    variant="ghost"
                    className="set-btn quiet"
                    onClick={() => handleToggleFavorite(fav)}
                  >
                    {t("action.remove")}
                  </Button>
                </Row>
              ))
            ) : (
              <p className="set-empty">{t("settings.favorites-empty")}</p>
            )}
            {opencodeProvider?.ok && (() => {
              const ocSetup = setup?.providers.find((sp) => sp.id === "opencode") ?? null;
              const ocInline = inlineTerm?.id === "opencode-quick" ? inlineTerm : null;
              const ocFallback = loginFallback?.id === "opencode-quick" ? loginFallback.command : null;
              return (
                <>
                  <Row
                    title={t("settings.opencode-actions-title")}
                    desc={t("settings.opencode-actions-desc")}
                  >
                    <Button
                      variant="secondary"
                      disabled={opencodeScanning || p.ws?.readyState !== 1}
                      onClick={scanOpenCodeModels}
                    >
                      {opencodeScanning ? t("settings.opencode-router.scanning") : t("settings.opencode-router.scan-models")}
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => triggerRowCommand("opencode-quick", withResolvedBinary(OPENCODE_GO_LOGIN_COMMAND, ocSetup?.binPath), "login")}
                    >
                      {t("setup.connect-opencode-go")}
                    </Button>
                    <Button
                      variant="ghost"
                      className="set-btn quiet"
                      onClick={() => triggerRowCommand("opencode-quick", withResolvedBinary(OPENCODE_PROVIDER_LOGIN_COMMAND, ocSetup?.binPath), "login")}
                    >
                      {t("setup.add-provider")}
                    </Button>
                  </Row>
                  {ocInline && (
                    <SetupInlineTerminal
                      key={`${ocInline.nonce}:${ocInline.command}`}
                      command={ocInline.command}
                      onClose={() => setInlineTerm(null)}
                    />
                  )}
                  {ocFallback && (
                    <SetupCommandFallback key={ocFallback} command={ocFallback} onHide={() => setLoginFallback(null)} />
                  )}
                </>
              );
            })()}
          </Group>
        </>
      )}

      {/* Bloc 3 : Non disponibles — fournisseurs sans accès utilisable pour
          l'instant (voir le commentaire sur `nonDisponibles` ci-dessus).
          L'information d'installation de l'ancienne section setup devient
          ici la pastille d'état et le bouton de la ligne. */}
      {nonDisponibles.length > 0 && (
        <>
          <div className="set-headline">
            <h2>{t("settings.models-unavailable")}</h2>
            <span className="set-headline-actions">
              <Button
                variant="ghost"
                className="set-btn quiet"
                title={t("settings.providers-recheck-title")}
                disabled={rechecking || p.ws?.readyState !== 1}
                onClick={recheckProviders}
              >
                {rechecking ? t("settings.checking") : t("settings.providers-recheck")}
              </Button>
            </span>
          </div>
          <p className="set-sub">{t("settings.models-unavailable-sub")}</p>
          <Group>
            {nonDisponibles.map((row) => {
              const su = setup?.providers.find((sp) => sp.id === row.id) ?? null;
              const fallback = loginFallback?.id === row.id ? loginFallback.command : null;
              const inline = inlineTerm?.id === row.id ? inlineTerm : null;
              const install = su && (!su.installed || su.auth === "not_installed") ? su.installCommand : null;
              const plan = install ? installPlan(install, setupEnv.tools) : null;
              return (
                <React.Fragment key={row.id}>
                <Row
                  title={row.label}
                  desc={su
                    ? (su.kind === "api"
                      ? `${t("settings.provider-api")} · ${su.defaultModel ?? ""}`
                      : (su.binPath || t("settings.path-missing")))
                    : (row.kind === "api" ? t("settings.key-missing") : t("settings.path-missing"))}
                >
                  <StatusBadge status={row.ok ? "success" : "error"}>
                    {row.ok ? t("settings.detected") : t("settings.absent")}
                  </StatusBadge>
                  {su && (
                    <StatusBadge status={authClass(su.auth)}>{authLabel(su.auth)}</StatusBadge>
                  )}
                  {plan ? (
                    <Button
                      variant="secondary"
                      onClick={() => triggerRowCommand(row.id, plan.command, "install")}
                    >
                      {plan.homebrewFirst ? t("setup.install-homebrew-first") : t("setup.install")}
                    </Button>
                  ) : null}
                  {row.id === "opencode" && su?.auth === "login_needed" ? (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        const command = withResolvedBinary(OPENCODE_GO_LOGIN_COMMAND, su.binPath);
                        triggerRowCommand(row.id, command, "login");
                      }}
                    >
                      {t("setup.connect-opencode-go")}
                    </Button>
                  ) : null}
                  {su?.auth === "login_needed" && su.loginCommand ? (
                    // ouvre le terminal Atelier avec la commande exacte
                    // annoncée par le harnais (binaire résolu : juste après
                    // une installation, son dossier n'est pas forcément dans
                    // le PATH) ; sans projet, terminal intégré en ligne (ou
                    // commande à copier si hors-ligne). Après le login : la
                    // ligne se rafraîchit au prochain providerStatus/setupStatus.
                    <Button
                      variant="secondary"
                      onClick={() => {
                        const command = withResolvedBinary(su.loginCommand!, su.binPath);
                        triggerRowCommand(row.id, command, "login");
                      }}
                    >
                      {t("settings.setup-login-terminal")}
                    </Button>
                  ) : null}
                  {row.version && <span className="setup-version">{row.version}</span>}
                </Row>
                {inline && (
                  <SetupInlineTerminal
                    key={`${inline.nonce}:${inline.command}`}
                    command={inline.command}
                    onClose={() => setInlineTerm(null)}
                  />
                )}
                {fallback && (
                  <SetupCommandFallback key={fallback} command={fallback} onHide={() => setLoginFallback(null)} />
                )}
                </React.Fragment>
              );
            })}
          </Group>
        </>
      )}

      {/* Bloc 4 : Avancé — ordre du sélecteur, fournisseurs API, slugs
          personnalisés (spec §6.1/§6.2). Chaque sous-bloc porte désormais son
          étiquette : le groupe « ordre du sélecteur » n'en avait AUCUNE
          avant cette tâche (revue du lot 1). */}
      <Advanced count={showOpenCodeRouter ? 4 : 3}>
        <p className="set-sub">{t("settings.providers-visibility-sub")}</p>
        {provs === null && <p className="set-empty">{t("settings.checking")}</p>}
        {provs && (() => {
          // Même tri que le tableau (fonction `sortProvidersByOrder`
          // partagée ci-dessus) : UNE source d'ordre pour toute la page.
          // Non filtré par `hiddenSet` ici — c'est justement l'endroit pour
          // démasquer un fournisseur masqué.
          const sorted = sortProvidersByOrder(provs, s.providerOrder ?? []);
          const move = (id: string, dir: -1 | 1) => {
            const ids = sorted.map((x) => x.id);
            const i = ids.indexOf(id);
            const j = i + dir;
            if (j < 0 || j >= ids.length) return;
            [ids[i], ids[j]] = [ids[j], ids[i]];
            save({ providerOrder: ids });
          };
          return (
            <Group label={t("settings.models-picker-order")}>
              {sorted.map((pr, i) => (
                <Row key={pr.id} title={pr.label}
                  desc={pr.ok
                    ? (pr.kind === "api" ? t("settings.provider-api") : pr.version ?? "")
                    : (pr.kind === "api" ? t("settings.key-missing") : t("settings.path-missing"))}>
                  <StatusBadge status={pr.ok ? "success" : "error"}>
                    {pr.ok ? t("settings.detected") : t("settings.absent")}
                  </StatusBadge>
                  <IconButton size="s" className="set-btn quiet" disabled={i === 0}
                    label={t("settings.provider-up")} onClick={() => move(pr.id, -1)}><ArrowUpIcon size={12} /></IconButton>
                  <IconButton size="s" className="set-btn quiet" disabled={i === sorted.length - 1}
                    label={t("settings.provider-down")} onClick={() => move(pr.id, 1)}><ArrowDownIcon size={12} /></IconButton>
                  <Toggle label={pr.label} checked={!hiddenSet.has(pr.id)} onChange={(v) => {
                    const next = new Set(s.hiddenProviders ?? []);
                    if (v) next.delete(pr.id); else next.add(pr.id);
                    save({ hiddenProviders: [...next] });
                  }} />
                </Row>
              ))}
            </Group>
          );
        })()}

        <Group label={t("settings.api-providers")}>
          {apiProvs.map((ap) => (
            <Row key={ap.id} title={ap.label}
              desc={`${ap.baseURL} · ${ap.protocol} · ${t("settings.api-models-count", { n: ap.models.length })}${ap.keySet ? "" : " · " + t("settings.key-missing")}`}>
              <Button variant="ghost" className="set-btn quiet" onClick={() => setApiForm({
                id: ap.id, label: ap.label, baseURL: ap.baseURL, protocol: ap.protocol,
                apiKey: "", models: ap.models.join(", "),
                modelMetadata: Object.fromEntries(Object.entries(ap.modelReasoning ?? {})
                  .map(([modelId, reasoning]) => [modelId, { reasoning }])),
              })}>{t("action.edit")}</Button>
              <Button variant="ghost" className="set-btn quiet set-destructive" onClick={() =>
                void (async () => {
                  const ok = await tauriConfirm(t("settings.api-delete-confirm", { id: ap.label || ap.id }), { kind: "warning" }).catch(() => false);
                  if (ok && p.ws?.readyState === 1) p.ws.send(JSON.stringify({ type: "deleteApiProvider", id: ap.id }));
                })()
              }>{t("action.delete")}</Button>
            </Row>
          ))}
          {!apiForm && (
            <Row title={t("settings.api-add")} desc={t("settings.api-add-desc")}>
              <Button onClick={() => setApiForm({
                id: "", label: "", baseURL: "", protocol: "openai", apiKey: "", models: "", modelMetadata: {},
              })}>{t("action.add")}</Button>
            </Row>
          )}
          {apiForm && (
            <div className="set-row" style={{ display: "block" }}>
              <FieldGroup className="tw:gap-2">
                <Field>
                  <FieldLabel className="tw:sr-only">{t("settings.api-label-ph")}</FieldLabel>
                  <Input className="set-text" placeholder={t("settings.api-label-ph")} value={apiForm.label}
                    onChange={(e) => setApiForm({ ...apiForm, label: e.target.value, id: apiForm.id || e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "") })} />
                </Field>
                <Field>
                  <FieldLabel className="tw:sr-only">Base URL</FieldLabel>
                  <Input className="set-text" placeholder="https://openrouter.ai/api/v1" value={apiForm.baseURL}
                    onChange={(e) => setApiForm({ ...apiForm, baseURL: e.target.value })} />
                </Field>
                <Field>
                  <FieldLabel className="tw:sr-only">Protocol</FieldLabel>
                  <SegmentedControl
                    label="Protocol"
                    value={apiForm.protocol}
                    onChange={(protocol) => {
                      if (protocol === "openai" || protocol === "anthropic") setApiForm({ ...apiForm, protocol });
                    }}
                    className="api-protocol"
                    options={[
                      { value: "openai", label: "OpenAI (/chat/completions)", ariaLabel: "OpenAI", className: "tw:px-2.5" },
                      { value: "anthropic", label: "Anthropic (/v1/messages)", ariaLabel: "Anthropic", className: "tw:px-2.5" },
                    ]}
                  />
                </Field>
                <Field>
                  <FieldLabel className="tw:sr-only">{t("settings.api-key-ph")}</FieldLabel>
                  <Input className="set-text" type="password" placeholder={t("settings.api-key-ph")} value={apiForm.apiKey}
                    onChange={(e) => setApiForm({ ...apiForm, apiKey: e.target.value })} />
                </Field>
                <div style={{ display: "flex", gap: 8 }}>
                  <Field className="tw:min-w-0 tw:flex-1">
                    <FieldLabel className="tw:sr-only">{t("settings.api-models-ph")}</FieldLabel>
                    <Input className="set-text" style={{ flex: 1 }} placeholder={t("settings.api-models-ph")} value={apiForm.models}
                      onChange={(e) => setApiForm({ ...apiForm, models: e.target.value })} />
                  </Field>
                  <Button variant="ghost" className="set-btn quiet" loading={apiModelsBusy} onClick={() => {
                    if (p.ws?.readyState !== 1) return;
                    setApiModelsBusy(true); setApiModels(null); setApiModelsError(""); setApiModelsQuery("");
                    p.ws.send(JSON.stringify({ type: "listApiModels", provider: {
                      id: apiForm.id, baseURL: apiForm.baseURL, protocol: apiForm.protocol,
                      ...(apiForm.apiKey ? { apiKey: apiForm.apiKey } : {}),
                    } }));
                  }}>{t("settings.api-detect")}</Button>
                </div>
                {apiModelsError && <InlineNotice tone="error" className="set-notice">{apiModelsError}</InlineNotice>}
                {apiModels && (() => {
                  const selected = new Set(apiForm.models.split(",").map((m) => m.trim()).filter(Boolean));
                  const q = apiModelsQuery.toLowerCase();
                  const shown = apiModels.filter((m) => !q || m.id.toLowerCase().includes(q)).slice(0, 200);
                  const toggle = (id: string) => {
                    const next = new Set(selected);
                    if (next.has(id)) next.delete(id); else next.add(id);
                    const model = apiModels.find((m) => m.id === id);
                    const modelMetadata = { ...(apiForm.modelMetadata ?? {}) };
                    if (model?.reasoning) modelMetadata[id] = { label: model.label, reasoning: model.reasoning };
                    setApiForm({ ...apiForm, models: [...next].join(", "), modelMetadata });
                  };
                  return (
                    <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 8 }}>
                      <Field>
                        <FieldLabel className="tw:sr-only">{t("settings.api-filter-ph")}</FieldLabel>
                        <Input className="set-text" placeholder={t("settings.api-filter-ph")} value={apiModelsQuery}
                          onChange={(e) => setApiModelsQuery(e.target.value)} />
                      </Field>
                      <div style={{ maxHeight: 220, overflowY: "auto", marginTop: 6 }}>
                        {shown.map((m) => (
                          <label key={m.id} style={{ display: "flex", gap: 8, alignItems: "center", padding: "3px 4px", cursor: "pointer" }}>
                            <Checkbox
                              checked={selected.has(m.id)}
                              aria-label={m.label || m.id}
                              onCheckedChange={() => toggle(m.id)}
                            >
                              <CheckboxIndicator />
                            </Checkbox>
                            <span style={{ fontSize: "var(--fs-m)" }}>{m.id}</span>
                            {m.reasoning && <StatusBadge>reasoning</StatusBadge>}
                          </label>
                        ))}
                        {shown.length === 0 && <p className="set-empty">{t("settings.api-no-match")}</p>}
                      </div>
                      <p className="set-sub" style={{ margin: "6px 0 0" }}>
                        {t("settings.api-detect-count", { total: apiModels.length, sel: selected.size })}
                      </p>
                    </div>
                  );
                })()}
                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                  <Button variant="ghost" className="set-btn quiet" onClick={() => setApiForm(null)}>{t("action.cancel")}</Button>
                  <Button onClick={() => {
                    if (p.ws?.readyState !== 1) return;
                    p.ws.send(JSON.stringify({ type: "saveApiProvider", provider: apiForm }));
                    setApiForm(null);
                  }}>{t("action.save")}</Button>
                </div>
              </FieldGroup>
            </div>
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
            <Input className="set-text" placeholder={t("settings.slug-placeholder")} value={slugText}
              onChange={(e) => setSlugText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && slugText.trim()) {
                  save({ customModels: [...customModels, { provider: slugProv, id: slugText.trim() }] });
                  setSlugText("");
                }
              }} />
            <Button onClick={() => {
              if (!slugText.trim()) return;
              save({ customModels: [...customModels, { provider: slugProv, id: slugText.trim() }] });
              setSlugText("");
            }}><PlusIcon />{t("action.add")}</Button>
          </Row>
          {customModels.length > 0 ? (
            customModels.map((m, i) => (
              <Row key={m.provider + ":" + m.id + ":" + i} title={m.id} desc={m.provider === "claude" ? "Claude" : "Codex"}>
                <Button variant="ghost" className="set-btn quiet set-destructive" onClick={() =>
                  save({ customModels: customModels.filter((_, j) => j !== i) })
                }>{t("action.remove")}</Button>
              </Row>
            ))
          ) : (
            <p className="set-empty">{t("settings.no-custom-models")}</p>
          )}
        </Group>

        {/* Routeur opencode (spec §7.2, tâche 5) : outil de curation, pas la
            vue quotidienne — n'apparaît que si le catalogue expose des
            routes opencode. `groups` passé NON filtré à dessein (voir le
            commentaire sur `openCodeGroups` ci-dessus) : le composant filtre
            lui-même en interne pour garder les épinglées visibles hors
            filtre. */}
        {showOpenCodeRouter && (() => {
          const ocSetup = setup?.providers.find((sp) => sp.id === "opencode") ?? null;
          const routerInline = inlineTerm?.id === "opencode-router" ? inlineTerm : null;
          const routerFallback = loginFallback?.id === "opencode-router" ? loginFallback.command : null;
          return (
            <div className="set-group">
              <div className="set-headline">
                <div className="set-group-label">{t("settings.opencode-router.section-title")}</div>
                <span className="set-headline-actions">
                  <Button
                    variant="ghost"
                    className="set-btn quiet"
                    disabled={opencodeScanning || p.ws?.readyState !== 1}
                    onClick={scanOpenCodeModels}
                  >
                    {opencodeScanning ? t("settings.opencode-router.scanning") : t("settings.opencode-router.scan-models")}
                  </Button>
                  <Button
                    variant="ghost"
                    className="set-btn quiet"
                    onClick={() => triggerRowCommand("opencode-router", withResolvedBinary(OPENCODE_GO_LOGIN_COMMAND, ocSetup?.binPath), "login")}
                  >
                    {t("setup.connect-opencode-go")}
                  </Button>
                  <Button
                    variant="ghost"
                    className="set-btn quiet"
                    onClick={() => triggerRowCommand("opencode-router", withResolvedBinary(OPENCODE_PROVIDER_LOGIN_COMMAND, ocSetup?.binPath), "login")}
                  >
                    {t("setup.add-provider")}
                  </Button>
                </span>
              </div>
              <p className="set-sub">{t("settings.opencode-router.section-desc")}</p>
              {routerInline && (
                <SetupInlineTerminal
                  key={`${routerInline.nonce}:${routerInline.command}`}
                  command={routerInline.command}
                  onClose={() => setInlineTerm(null)}
                />
              )}
              {routerFallback && (
                <SetupCommandFallback key={routerFallback} command={routerFallback} onHide={() => setLoginFallback(null)} />
              )}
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
            </div>
          );
        })()}
      </Advanced>
    </>
  );
}

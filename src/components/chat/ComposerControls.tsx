// ComposerControls (plan 015, slice 5) : barre du composer — menu +, mode de
// permission, anneau de contexte, sélecteurs provider/modèle/effort, envoi/
// stop/queue. JSX déplacé verbatim ; états et catalogues restent chez Chat.
import React, { Fragment, useEffect, useRef, useState } from "react";
import { t } from "../../lib/i18n";
import { shortcutLabel } from "../../lib/shortcutLabel";
import { Select } from "../Select";
import { PlusIcon, ProviderIcon, ZapIcon } from "../icons";
import { ProviderInfo } from "../../lib/providers";
import { ButtonGroup, ButtonGroupSeparator } from "../shadcn/button-group";
import { Toggle } from "../shadcn/toggle";
import { LazyDropdownMenu } from "../ui/LazyDropdownMenu";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Tooltip } from "../ui/Tooltip";
import { LiveContextEye, type LiveContextBinding } from "./LiveContextEye";
import { RowButton } from "../ui";
import { Kbd } from "../shadcn/kbd";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "../shadcn/popover";
import { Field, FieldLabel } from "../shadcn/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../shadcn/input-group";
import type { FollowUpMode } from "../../lib/chatDraftStore";
import { KbPicker, type KbBinding } from "./KbPicker";
import { ConsigneMenu } from "./ConsigneMenu";
import { KERNEL_PROVIDERS } from "../../lib/kernel";
import { LiveClock } from "./LiveClock";

/** Crochets de cellule : le noyau Python du fil. */
function KernelGlyph() {
  return (
    <BracketsIcon size={14} />
  );
}
import type { Consigne, ConsigneDuFil } from "../../lib/consignes";
import type { Specialiste } from "../../lib/specialistes";
import { codexSupportsFastMode, groupAntigravityModels, modelDisplayLabel } from "../../lib/modelCatalog";
import { OPENCODE_GO_LOGIN_COMMAND, launchAgentSetupCommand } from "../../lib/setupEnvironment";
import { wsSend } from "../../lib/wsBus";
import { ArrowUpIcon, BracketsIcon, ChevronDownIcon, CircleQuestionMarkIcon, EllipsisIcon, FileTextIcon, ListIcon, LockOpenIcon, MicIcon, PaperclipIcon, PencilIcon, RotateCcwIcon, RotateCwIcon, SearchIcon, ShieldCheckIcon, SquareIcon, TargetIcon } from "lucide-react";
import type { DictationPhase } from "./useComposerDictation";
import { modeApresPlan } from "./modeApresPlan";
import { MenuChevron, MenuRadio, MenuStar, MenuSwitch, MenuTitle } from "./composerMenuParts";

const PERMISSION_MODES = [
  // mode auto du CLI Claude (2026-11-10) : un classifieur approuve le courant
  // et arrête le risqué. Seul Claude le déclare dans ses capabilities ; en
  // tête, il occupe toute la largeur du menu (5 tuiles, cf. App.css).
  { id: "auto", labelKey: "permission.auto", descKey: "permission.auto-desc" },
  { id: "bypassPermissions", labelKey: "permission.full", descKey: "permission.full-desc" },
  { id: "acceptEdits", labelKey: "permission.accept-edits", descKey: "permission.accept-edits-desc" },
  { id: "default", labelKey: "action.ask-default", descKey: "permission.ask-desc" },
  { id: "plan", labelKey: "permission.plan", descKey: "permission.plan-desc" },
] as const;

/** Signe du mode de permission — même icône dans le déclencheur et dans le
 *  menu. Monochrome et fine comme tout le jeu d'icônes : c'est la
 *  FORME qui dit le mode (cadenas ouvert, crayon, question, feuille), pas une
 *  couleur — la barre du composer n'a pas à clignoter pour être lue. */
function PermissionIcon({ mode }: { mode: string }) {
  // bouclier coché : tout passe, après un contrôle ; cadenas ouvert : plus rien
  // ne demande ; crayon : les écritures passent ; feuille : on écrit un plan ;
  // question : chaque action est soumise
  const Glyph = mode === "auto" ? ShieldCheckIcon : mode === "bypassPermissions" ? LockOpenIcon
    : mode === "acceptEdits" ? PencilIcon : mode === "plan" ? FileTextIcon : CircleQuestionMarkIcon;
  return <Glyph size={14} />;
}

type ModelEntry = { id: string; label: string };

/** Scinde un libellé de modèle en route (« openrouter/ ») et nom court.
 * La route recule d'un cran typographique dans la barre : un fil connaît déjà
 * son provider, c'est le modèle qui porte la lecture. Sans « / », tout le
 * libellé est le nom. */
export function splitModelLabel(label: string): { route: string; name: string } {
  const cut = label.lastIndexOf("/");
  if (cut < 0) return { route: "", name: label };
  return { route: label.slice(0, cut + 1), name: label.slice(cut + 1) };
}

/** Couleur de l'anneau de contexte. L'anneau vivait en doré dès 61 % — donc
 * presque tout le temps, et la couleur ne voulait plus rien dire. Il reste
 * gris tant que rien n'est à décider, prend un doré éteint quand la
 * compaction approche vraiment, et ne passe au rouge qu'au bord de la
 * fenêtre. */
export function contextRingStroke(pct: number): string {
  if (pct > 92) return "var(--status-error)";
  if (pct > 80) return "color-mix(in srgb, var(--status-warning) 55%, var(--mark-neutral-strong))";
  return "var(--mark-neutral-strong)";
}

/** Largeur de barre sous laquelle la pilule du spécialiste tombe au glyphe
 *  (l'effort, lui, quitte le bouton modèle quand la barre se replie). */
export const COMPOSER_COMPACT_AT = 600;
/** Largeur de barre sous laquelle les contrôles secondaires passent dans le
 *  plateau « … » (base, œil, noyau, permission, contexte, chrono). */
export const COMPOSER_FOLD_AT = 420;
/** Largeur de barre sous laquelle le spécialiste rejoint aussi le plateau :
 *  le nom du modèle garde de quoi se lire. */
export const COMPOSER_TINY_AT = 300;

/** Largeur de la barre, suivie au redimensionnement. `null` avant la
 *  première mesure, sans ResizeObserver, ou quand la barre n'a pas de
 *  boîte (masquée, jsdom) : rien ne se replie sur une largeur inconnue. */
function useBarWidth(ref: React.RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const width = Math.round(el.getBoundingClientRect().width);
      setWidth(width > 0 ? width : null);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

export function ComposerControls(p: {
  dictation?: { available: boolean; phase: DictationPhase; toggle: () => void };
  // état composer (possédé par Chat)
  hasContent: boolean;
  provider: string;
  model: string;
  setModel: React.Dispatch<React.SetStateAction<string>>;
  effort: string;
  setEffort: (v: string) => void;
  /** Niveau de service Codex : `true` = Fast (service_tier priority). */
  fastMode: boolean;
  setFastMode: (v: boolean) => void;
  permissionMode: string;
  setPermissionMode: React.Dispatch<React.SetStateAction<string>>;
  plusOpen: boolean;
  setPlusOpen: React.Dispatch<React.SetStateAction<boolean>>;
  menuOpen: boolean;
  setMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  effortOpen: boolean;
  setEffortOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setGoalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  attachFiles: () => void;
  // catalogues/helpers (closures Chat)
  providerInfo: (pv?: string) => ProviderInfo | undefined;
  resolvedModelId: (pv?: string, modelId?: string) => string;
  autoReasoningLabel: (info: ProviderInfo | undefined, modelId: string) => string;
  levelsFor: (pv: string, modelId: string) => string[];
  effortFor: (pv: string, modelId: string) => string;
  modelsFor: (pv: string) => ModelEntry[];
  sortByFav: (models: ModelEntry[], pv: string) => ModelEntry[];
  modelLabel: (m: ModelEntry, pv: string) => string;
  modelButtonLabel: string;
  favModels: string[];
  toggleFavModel: (key: string) => void;
  // hôte (mêmes clés que les p.* du JSX d'origine)
  usage: { context: number; output: number; cost: number | null; turns: number | null; window?: number | null } | null;
  disabled: boolean;
  workingSince: number | null;
  onStop: () => void;
  onSubmit: (prompt: string, provider: string, model: string, effort: string, permissionMode: string, mode: "steer" | "queue", fastMode: boolean) => boolean | void;
  followUpMode: FollowUpMode;
  onGoal?: (action: "set" | "clear", objective?: string, status?: "active" | "paused") => void;
  defaults: {
    autoReview?: { enabled: boolean };
    /** Mode de permission par défaut (Settings) : repli de la sortie du mode Plan. */
    defaultPermissionMode?: string;
    /** Catalogue des consignes de réponse (plan 2026-09-01) — Settings.consignes. */
    consignes?: Consigne[];
    /** Spécialistes (plan specialistes-2026-10-18) — Settings.specialistes. */
    specialistes?: Specialiste[];
  };
  onOpenModelSettings?: () => void;
  // base de connaissances (plan 049 T3) — picker d'attache par conversation
  kb?: KbBinding;
  // œil du contexte vivant (2026-11-09) — absent hors de l'app (bancs, QuickAsk)
  liveContext?: LiveContextBinding;
  // consigne de réponse du fil actif (plan 2026-09-01)
  consigneDuFil: ConsigneDuFil | null;
  onChoisirConsigne: (choix: ConsigneDuFil | null) => void;
  onOuvrirReglagesConsignes: (section?: string) => void;
  /** Noyau Python persistant du fil (chantier 5) ; absent sans fil actif. */
  kernel?: { on: boolean };
  /** Fil affiché (projet:fil) : le mode d'avant Plan est mémorisé par fil. */
  scopeKey?: string;
}) {
  const {
    provider, model, setModel, effort, setEffort, fastMode, setFastMode,
    permissionMode, setPermissionMode, plusOpen, setPlusOpen, menuOpen, setMenuOpen,
    effortOpen, setEffortOpen,
    setGoalOpen, attachFiles, providerInfo, resolvedModelId, autoReasoningLabel,
    levelsFor, effortFor, modelsFor, sortByFav, modelLabel, modelButtonLabel,
    favModels, toggleFavModel,
  } = p;
  // Gating par capabilities sidecar (plan 025, step 9) : seuls les contrôles
  // réellement supportés apparaissent. Vieux sidecar (capabilities absentes) :
  // comportement historique conservé — sélecteur complet, goals si Codex.
  const caps = providerInfo()?.capabilities;
  const allowedPermissionModes = caps
    ? caps.permissionModes ?? []
    : PERMISSION_MODES.map((m) => m.id);
  // seuls les modes connus du front sont listés, dans l'ordre UI existant
  const permissionOptions = PERMISSION_MODES.filter((m) => allowedPermissionModes.includes(m.id));
  // Dernier mode hors Plan, quel que soit le chemin d'entrée en Plan (menu +,
  // sélecteur, /plan) : c'est lui que l'entrée « Mode plan » rend en sortie.
  // Mémorisé PAR FIL : le composer survit à un changement de fil, et le mode
  // d'un autre fil ne doit pas ressortir ici. Au rendu où le fil change, le
  // mode affiché est encore celui de l'ancien fil (Chat l'hydrate dans un
  // effet, qui court APRÈS celui-ci) : on n'enregistre rien à ce rendu-là.
  // Sans dépendances : le rendu suivant enregistre le mode hydraté, même
  // quand il est égal à celui de l'ancien fil.
  const modeAvantPlan = useRef<Map<string, string>>(new Map());
  const filCourant = p.scopeKey ?? "";
  const filVu = useRef(filCourant);
  useEffect(() => {
    if (filVu.current !== filCourant) {
      filVu.current = filCourant;
      return;
    }
    if (permissionMode !== "plan") modeAvantPlan.current.set(filCourant, permissionMode);
  });
  const goalsSupported = caps ? caps.goals === true : provider === "codex";
  const activeProviderInfo = providerInfo();
  const effortTitle = activeProviderInfo?.kind === "api" ? t("chat.thinking") : t("chat.effort");
  const effortLevels = levelsFor(provider, resolvedModelId());
  const effortLabels: Record<string, string> = {
    "": activeProviderInfo?.kind === "api"
      ? autoReasoningLabel(activeProviderInfo, resolvedModelId())
      : t("common.auto-default"),
    none: "Off",
    // thinking Kimi : valeurs natives off/on (plan 046, décision 10)
    off: "Off",
    on: "On",
    minimal: "Minimal",
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "Extra High",
    max: "Max",
    // Cran terminal de Claude Code : xhigh + orchestration multi-agents, posé
    // par --settings côté Rust. Session seulement, comme /effort ultracode.
    ultracode: "Ultracode",
  };
  const effortIndex = Math.max(0, effortLevels.indexOf(effort));
  const effortSummary = effortLabels[effort] ?? effort;
  // Palier rétabli par ↺ : préférence du modèle, sinon défaut annoncé par le
  // catalogue, sinon medium. Sert aussi à éteindre ↺ et à marquer « par défaut ».
  const effortDefault = (() => {
    const preferred = effortFor(provider, resolvedModelId());
    const fallback = activeProviderInfo?.modelReasoning?.[resolvedModelId()]?.default_effort ?? "";
    if (!effortLevels.length) return "";
    return effortLevels.includes(preferred) ? preferred
      : effortLevels.includes(fallback) ? fallback
      : effortLevels.includes("medium") ? "medium" : effortLevels[0];
  })();
  const effortIsDefault = effort === effortDefault;
  // Cran terminal séparé : « ultracode » n'est pas la suite du même continuum
  // (xhigh + orchestration multi-agents, session seulement). Il vit dans un
  // segment détaché, en contour tant qu'il n'est pas choisi. Sous trois
  // paliers, la coupure mangerait l'échelle : jauge uniforme.
  const effortHasUltra = effortLevels.length >= 3
    && effortLevels[effortLevels.length - 1] === "ultracode";
  const effortIsUltra = effortHasUltra && effort === "ultracode";
  // Jauge segmentée (piste B, 2026-10-21) : un segment par palier. Les
  // segments s'allument en cascade, 15 ms d'écart, dans le sens du geste —
  // d'où le palier précédent, lu au rendu et mis à jour après.
  const effortPrevIndex = useRef(effortIndex);
  useEffect(() => { effortPrevIndex.current = effortIndex; }, [effortIndex]);
  // Remis à zéro dans les gestes qui ferment le panneau ou quittent la jauge.
  const [effortHover, setEffortHover] = useState<number | null>(null);
  const [scanningOpenCode, setScanningOpenCode] = useState(false);
  const openCodeModelsSig = (providerInfo("opencode")?.models ?? []).join("\n");
  useEffect(() => {
    setScanningOpenCode(false);
  }, [openCodeModelsSig]);
  useEffect(() => {
    if (!scanningOpenCode) return;
    const timer = window.setTimeout(() => setScanningOpenCode(false), 15_000);
    return () => window.clearTimeout(timer);
  }, [scanningOpenCode]);
  const effortLitUpTo = effortIsUltra ? effortLevels.length - 2 : effortIndex;
  const effortSegDelay = (index: number) => {
    const prev = effortPrevIndex.current;
    if (prev === effortIndex) return 0;
    const step = effortIndex > prev ? index - prev - 1 : prev - index;
    return Math.max(0, Math.min(6, step)) * 15;
  };
  /** Palier sous le pointeur : le segment qui contient x (demi-écart compris).
   *  Le cran terminal ne s'attrape que dans son propre segment : c'est ce qui
   *  empêche un glissé distrait de basculer la session en ultracode. */
  const effortIndexAt = (track: HTMLElement, clientX: number) => {
    const segs = [...track.querySelectorAll<HTMLElement>("[data-ef-index]")];
    const last = effortLevels.length - 1;
    for (const seg of segs) {
      const rect = seg.getBoundingClientRect();
      if (clientX >= rect.left - 2 && clientX <= rect.right + 2) return Number(seg.dataset.efIndex);
    }
    const first = segs[0]?.getBoundingClientRect();
    if (first && clientX < first.left) return 0;
    const end = segs[segs.length - 1]?.getBoundingClientRect();
    if (end && clientX > end.right) return last;
    // dans la coupure avant ultracode : on reste sur l'échelle
    return effortHasUltra ? last - 1 : Math.min(last, effortIndex);
  };
  // Niveau de service Codex (Fast = service_tier `priority`). Ni un modèle ni
  // un effort : orthogonal aux deux, d'où un contrôle distinct entre eux. Les
  // autres providers n'exposent aucun équivalent → contrôle absent.
  const tierModelId = resolvedModelId();
  const tierSupported = provider === "codex" && codexSupportsFastMode(tierModelId);
  const tierValue = fastMode && tierSupported ? "priority" : "default";
  const tierHint = tierSupported
    ? t("chat.service-tier-hint")
    : t("chat.service-tier-unsupported", { model: modelDisplayLabel(provider, tierModelId) });
  const queueSupported = caps?.queue !== false;
  const steeringSupported = caps?.steering !== false;
  const preferredFollowUpMode: FollowUpMode = p.followUpMode === "steer" && steeringSupported
    ? "steer"
    : queueSupported ? "queue" : "steer";
  const alternateFollowUpMode: FollowUpMode | null = preferredFollowUpMode === "queue" && steeringSupported
    ? "steer"
    : preferredFollowUpMode === "steer" && queueSupported ? "queue" : null;
  const followUpLabel = (mode: FollowUpMode) => t(mode === "queue" ? "action.queue" : "action.steer");
  // navigation clavier des menus (plan 020, étape 6) : flèches + Échap ;
  // focus posé sur le premier item à l'ouverture, rendu au déclencheur en sortie
  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const modelBtnRef = useRef<HTMLButtonElement | null>(null);
  const effortMenuRef = useRef<HTMLDivElement | null>(null);
  const effortTrackRef = useRef<HTMLDivElement | null>(null);
  const effortBtnRef = modelBtnRef;
  const [modelQuery, setModelQuery] = useState("");
  useEffect(() => {
    if (!menuOpen) {
      setModelQuery("");
      return;
    }
    const selector = provider === "opencode" ? "input[type=search]" : "button";
    modelMenuRef.current?.querySelector<HTMLElement>(selector)?.focus();
  }, [menuOpen, provider]);
  function menuKeys(close: () => void, anchor: React.RefObject<HTMLButtonElement | null>) {
    return (e: React.KeyboardEvent) => {
      const panel = e.currentTarget as HTMLElement;
      const items = Array.from(panel.querySelectorAll<HTMLButtonElement>("button:not([disabled])"));
      if (!items.length) return;
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === "ArrowDown") { e.preventDefault(); items[(idx + 1) % items.length].focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); items[(idx - 1 + items.length) % items.length].focus(); }
      else if (e.key === "Escape") { e.stopPropagation(); close(); anchor.current?.focus(); }
    };
  }
  const [ctxPopOpen, setCtxPopOpen] = useState(false);
  // Barre étroite (2026-11-12) : sous COMPOSER_FOLD_AT px, les contrôles
  // d'état secondaires (base, œil, noyau, permission, contexte, chrono)
  // passent dans un plateau « … » au lieu de se chevaucher ; sous
  // COMPOSER_TINY_AT, le spécialiste et le micro les rejoignent. Mesuré sur la
  // barre elle-même : le chat peut être étroit dans une fenêtre large.
  const barRef = useRef<HTMLDivElement | null>(null);
  const barWidth = useBarWidth(barRef);
  const folded = barWidth != null && barWidth < COMPOSER_FOLD_AT;
  const compact = barWidth != null && barWidth < COMPOSER_COMPACT_AT;
  const tiny = barWidth != null && barWidth < COMPOSER_TINY_AT;
  // le plateau n'existe qu'une fois la barre repliée : ouvert = demandé ET replié
  const [trayWanted, setTrayOpen] = useState(false);
  const trayOpen = folded && trayWanted;
  const contextWindow = p.usage
    ? p.usage.window
      ?? (model.includes("[1m]") ? 1_000_000
        : /^grok-4\.5\b/.test(model) ? 500_000
          : /(^|\/)(kimi-)?k3\b/.test(model) ? 1_000_000
            : /(^|\/)kimi-for-coding/.test(model) ? 262_144
              : 200_000)
    : 200_000;
  const contextPct = p.usage ? Math.min(100, Math.round((p.usage.context / contextWindow) * 100)) : 0;
  // Jauge de contexte en camembert (CHAT-19 / TRANS-15) : un cercle-piste
  // visible et un secteur plein, jamais l'arc ouvert d'un spinner.
  const contextRadius = 2.75;
  const contextCircumference = 2 * Math.PI * contextRadius;
  const contextWindowLabel = contextWindow >= 1_000_000
    ? `${(contextWindow / 1_000_000).toFixed(contextWindow % 1_000_000 === 0 ? 0 : 1)}M`
    : `${Math.round(contextWindow / 1000)}k`;
  const consigneNode = (
    <ConsigneMenu
      consignes={p.defaults.consignes ?? []}
      actif={p.consigneDuFil}
      provider={provider}
      onChoisir={p.onChoisirConsigne}
      onOuvrirReglages={() => p.onOuvrirReglagesConsignes()}
      specialistes={p.defaults.specialistes ?? []}
      onGererSpecialistes={() => p.onOuvrirReglagesConsignes("specialistes")}
    />
  );
  const kbNode = p.kb ? <KbPicker binding={p.kb} /> : null;
  const eyeNode = p.liveContext ? <LiveContextEye binding={p.liveContext} /> : null;
  const kernelNode = p.kernel?.on ? (
    <RowButton
      className="consigne-trigger kernel-trigger"
      aria-label={t("kernel.open-panel")}
      title={t("kernel.open-panel")}
      onClick={() => window.dispatchEvent(new CustomEvent("kernel-panel-toggle"))}
    >
      <KernelGlyph />
    </RowButton>
  ) : null;
  const permissionNode = permissionOptions.length > 0 ? (
    <Select
      compact
      className="permission-select"
      menuClassName="composer-menu cm-panel composer-permission-menu"
      menuLabel={<MenuTitle value={t((PERMISSION_MODES.find((m) => m.id === permissionMode)?.labelKey ?? "action.ask-default") as any)}>{t("permission.menu-title")}</MenuTitle>}
      triggerIcon={<PermissionIcon mode={permissionMode} />}
      title={`${t("settings.permission-default")} — ${t(
        (PERMISSION_MODES.find((m) => m.id === permissionMode)?.labelKey ?? "action.ask-default") as any,
      )}`}
      value={permissionMode}
      onChange={setPermissionMode}
      options={permissionOptions.map((m) => ({
        value: m.id,
        label: t(m.labelKey as any),
        // variante C (2026-11-09) : tuiles 2 × 2, chacune dit ce
        // que le mode autorise
        description: t(m.descKey),
        // l'icône est portée par l'option : même signe dans le
        // déclencheur et dans le menu (App.css, .perm-icon)
        icon: <span className="perm-icon"><PermissionIcon mode={m.id} /></span>,
      }))}
    />
  ) : null;
  const ringNode = p.usage ? (
    <Popover open={ctxPopOpen} onOpenChange={setCtxPopOpen}>
      <PopoverTrigger
        render={
          <RowButton
            className={`ctx-ring-wrap${ctxPopOpen ? " is-open" : ""}`}
            aria-label={t("chat.context-window")}
            aria-expanded={ctxPopOpen}
            aria-haspopup="dialog"
          >
            <svg className="ctx-ring" data-icon-stroke="keep" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <circle cx="7" cy="7" r="6.25" fill="none" stroke="var(--border-default)" strokeWidth="1.5" />
              <circle cx="7" cy="7" r={contextRadius} fill="none"
                stroke={contextRingStroke(contextPct)}
                strokeWidth={contextRadius * 2}
                strokeDasharray={`${(Math.max(contextPct, 4) / 100) * contextCircumference} ${contextCircumference}`}
                transform="rotate(-90 7 7)" />
            </svg>
          </RowButton>
        }
      />
      <PopoverContent plain side="top" align="end" sideOffset={8} className="composer-menu cm-panel ctx-pop">
        {/* Variante C (2026-11-09) : titre + pourcentage, jauge et
            chiffres alignés dans un encart. */}
        <PopoverTitle aria-label={t("chat.context-window")}><MenuTitle value={`${contextPct} %`}>{t("chat.context-window")}</MenuTitle></PopoverTitle>
        <div className="cm-card ctx-card">
          <span className="ctx-meter" aria-hidden="true"><i style={{ width: `${Math.max(contextPct, 1)}%` }} /></span>
          <dl className="ctx-kv">
            <dt>{t("chat.ctx-used")}</dt><dd>{Math.round(p.usage.context / 1000)}k / {contextWindowLabel}</dd>
            <dt>{t("chat.ctx-last-output")}</dt><dd>{Math.round(p.usage.output / 1000 * 10) / 10}k</dd>
            {p.usage.turns != null && <><dt>{t("chat.ctx-turns")}</dt><dd>{p.usage.turns}</dd></>}
            {p.usage.cost != null && <><dt>{t("chat.ctx-cost")}</dt><dd>${p.usage.cost.toFixed(2)}</dd></>}
          </dl>
        </div>
      </PopoverContent>
    </Popover>
  ) : null;
  const micNode = p.dictation?.available ? (
    <IconButton
      size="s"
      className="ghost composer-dictation"
      label={t(p.dictation.phase === "idle" ? "dictation.start" : "dictation.stop")}
      title={t(p.dictation.phase === "idle" ? "dictation.start" : "dictation.stop")}
      aria-pressed={p.dictation.phase !== "idle"}
      disabled={p.disabled || p.dictation.phase === "finishing"}
      onMouseDown={(event) => event.preventDefault()}
      onClick={p.dictation.toggle}
    >
      {p.dictation.phase === "idle"
        ? <MicIcon data-icon="inline-start" aria-hidden="true" />
        : <SquareIcon data-icon="inline-start" aria-hidden="true" />}
    </IconButton>
  ) : null;
  // Temps du TOUR : une seule place, à côté du bouton qui l'arrête (ou dans
  // le plateau quand la barre est repliée).
  const clockNode = p.workingSince != null
    ? <LiveClock since={p.workingSince} className="composer-turn-clock" label={t("chat.turn-elapsed")} />
    : null;
  return (
    <>
        <div ref={barRef} className={`composer-bar${compact ? " is-compact" : ""}${folded ? " is-folded" : ""}`}>
          <ButtonGroup className="composer-tool-group">
            {/* Menu.Root ne rend AUCUN élément DOM lui-même (contexte pur) — le
                borner au trigger+content laisse KbPicker et ConsigneMenu, qui
                portent chacun leur PROPRE Menu.Root/Popover, en simples
                frères dans ce ButtonGroup au lieu de descendants d'un menu
                étranger (deux Menu.Root imbriqués se disputeraient Échap et
                la détection de clic extérieur — pas prouvé sûr, retiré). Le
                DOM et la mise en page du groupe restent inchangés. */}
            <LazyDropdownMenu
              open={plusOpen}
              onOpenChange={setPlusOpen}
              side="top"
              sideOffset={8}
              align="start"
              className="composer-menu cm-panel composer-add-menu plus-up"
              label={t("action.add-file-image")}
              trigger={(
                <IconButton
                  size="s"
                  className="ghost"
                  label={t("action.add-file-image")}
                  title={t("action.add-file-image")}
                >
                  <PlusIcon />
                </IconButton>
              )}
              groups={[
                // Variante C (2026-11-09) : les deux actions en tuiles, les
                // modes dans un encart, chacun avec son interrupteur.
                { key: "actions", className: "cm-tiles", items: [
                  {
                    key: "attach-files",
                    className: "mp-item cm-tile",
                    label: <><PaperclipIcon size={16} /><span>{t("composer.add-tile")}</span></>,
                    onSelect: attachFiles,
                  },
                  {
                    key: "quick-ask",
                    className: "mp-item cm-tile",
                    label: <><ZapIcon /><span>{t("qa.open")}</span><Kbd>{shortcutLabel("mod+alt+K")}</Kbd></>,
                    onSelect: () => window.dispatchEvent(new CustomEvent("quick-ask-toggle")),
                  },
                ] },
                { key: "modes", card: true, items: [
                  ...(allowedPermissionModes.includes("plan") ? [{
                    key: "permission-plan",
                    checked: permissionMode === "plan",
                    keepOpen: false,
                    className: "mp-item cm-switch-row",
                    label: <><ListIcon size={14} /><span>{t("permission.plan")}</span><MenuSwitch /></>,
                    onSelect: () => setPermissionMode(permissionMode === "plan"
                      ? modeApresPlan(modeAvantPlan.current.get(filCourant), allowedPermissionModes, p.defaults.defaultPermissionMode)
                      : "plan"),
                  }] : []),
                  {
                    key: "auto-review",
                    checked: !!p.defaults.autoReview?.enabled,
                    keepOpen: false,
                    className: "mp-item cm-switch-row",
                    label: <><ShieldCheckIcon size={14} /><span>Auto-review</span><MenuSwitch /></>,
                    onSelect: () => window.dispatchEvent(new CustomEvent("autoreview-toggle")),
                  },
                  ...(p.kernel && KERNEL_PROVIDERS.includes(provider) ? [{
                    key: "kernel",
                    checked: p.kernel.on,
                    keepOpen: false,
                    className: "mp-item cm-switch-row",
                    label: <><KernelGlyph /><span>{t("kernel.menu")}</span><MenuSwitch /></>,
                    onSelect: () => window.dispatchEvent(new CustomEvent("kernel-toggle")),
                  }] : []),
                  ...(goalsSupported && p.onGoal ? [{
                    key: "goal",
                    className: "mp-item",
                    label: <><TargetIcon size={14} /><span>{t("goal.menu")}</span><MenuChevron /></>,
                    onSelect: () => setGoalOpen((v) => !v),
                  }] : []),
                ] },
              ]}
            />
          </ButtonGroup>
          <ButtonGroup className="composer-context-rail">
            {!folded && kbNode}
            {!tiny && consigneNode}
            {!folded && <>{eyeNode}{kernelNode}{permissionNode && <><ButtonGroupSeparator />{permissionNode}</>}</>}
            {folded && (
              <Popover open={trayOpen} onOpenChange={setTrayOpen}>
                <PopoverTrigger
                  render={
                    <IconButton
                      size="s"
                      className={`ghost composer-more${trayOpen ? " is-open" : ""}`}
                      label={t("composer.more-controls")}
                      title={t("composer.more-controls")}
                    >
                      <EllipsisIcon />
                    </IconButton>
                  }
                />
                <PopoverContent plain side="top" align="start" sideOffset={8} className="composer-menu cm-panel composer-tray composer-context-rail"
                  aria-label={t("composer.more-controls")}>
                  {tiny && consigneNode}{kbNode}{eyeNode}{kernelNode}
                  {permissionNode && <><ButtonGroupSeparator />{permissionNode}</>}
                  {ringNode && <><ButtonGroupSeparator />{ringNode}</>}
                  {tiny && micNode}
                  {clockNode && <><ButtonGroupSeparator />{clockNode}</>}
                </PopoverContent>
              </Popover>
            )}
          </ButtonGroup>
          <span className="flex" />
          {!folded && ringNode}
          <span className="model-pick effort-pick">
            <Popover
              open={menuOpen || effortOpen}
              onOpenChange={(next) => {
                if (!next) {
                  setMenuOpen(false);
                  setEffortOpen(false);
                  setEffortHover(null);
                } else if (effortLevels.length >= 2 || provider === "codex") {
                  setEffortOpen(true);
                } else {
                  setMenuOpen(true);
                }
              }}
            >
            {menuOpen && (() => {
              // Un fil possède déjà son provider. Le picker de modèles reste
              // strictement dans ce provider; changer de provider se fait lors
              // de la création d'un nouveau chat, jamais depuis ce popover.
              const menuProvider = provider;
              const menuInfo = providerInfo(menuProvider) ?? {
                id: menuProvider as ProviderInfo["id"],
                label: menuProvider === "claude"
                  ? "Claude Code"
                  : menuProvider === "opencode"
                    ? "OpenCode"
                    : menuProvider.charAt(0).toUpperCase() + menuProvider.slice(1),
                kind: "cli" as const,
                version: null,
                ok: true,
                models: [],
                defaultModel: "",
                efforts: [],
              };
              const sortedModels = sortByFav(modelsFor(menuProvider), menuProvider);
              const activeModelId = resolvedModelId(menuProvider);
              const normalizedQuery = modelQuery.trim().toLowerCase();
              const menuModels = menuProvider === "opencode"
                ? sortedModels.filter((entry) => !normalizedQuery
                    || entry.id.toLowerCase().includes(normalizedQuery)
                    || modelLabel(entry, menuProvider).toLowerCase().includes(normalizedQuery))
                : sortedModels;
              return (
                <PopoverContent
                  plain
                  side="top"
                  align="end"
                  sideOffset={8}
                  className="composer-menu cm-panel mp-menu model-menu model-only"
                  ref={modelMenuRef}
                  role="menu"
                  aria-label={t("chat.model-title")}
                  anchor={modelBtnRef}
                  finalFocus={modelBtnRef}
                  onKeyDown={menuKeys(() => setMenuOpen(false), modelBtnRef)}
                >
                  {false && <div className="model-provider-list model-effort-legacy" aria-hidden="true">
                    {(() => {
                      // effort du provider COURANT — popover unique modèle+effort
                      // (décision composer 2026-07-09 : options avancées en popover,
                      // valeur active toujours résumée dans la barre)
                      const info = providerInfo();
                      const effortTitle = info?.kind === "api" ? t("chat.thinking") : t("chat.effort");
                      const lvls = levelsFor(provider, resolvedModelId());
                      if (lvls.length < 2) return null;
                      const labels: Record<string, string> = {
                        "": info?.kind === "api" ? autoReasoningLabel(info, resolvedModelId()) : t("common.auto-default"),
                        none: "Off", low: "Low", medium: "Medium", high: "High",
                        xhigh: "Extra High", max: "Max", minimal: "Minimal",
                      };
                      const idx = Math.max(0, lvls.indexOf(effort));
                      const pick = (e: React.PointerEvent) => {
                        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        const i = Math.min(lvls.length - 1, Math.max(0,
                          Math.round(((e.clientX - r.left) / r.width) * (lvls.length - 1))));
                        if (lvls[i] !== effort) setEffort(lvls[i]);
                      };
                      return (
                        <div className="ef-block">
                          <div className="mp-sep" />
                          <div className="ef-title">{effortTitle} <b>{labels[effort] ?? effort}</b></div>
                                <div className="ef-track"
                            role="slider"
                            tabIndex={0}
                            aria-label={effortTitle}
                            aria-valuemin={0}
                            aria-valuemax={lvls.length - 1}
                            aria-valuenow={idx}
                            aria-valuetext={labels[effort] ?? effort}
                            onKeyDown={(e) => {
                              if (e.key === "ArrowRight" || e.key === "ArrowUp") {
                                e.preventDefault(); e.stopPropagation();
                                setEffort(lvls[Math.min(lvls.length - 1, idx + 1)]);
                              } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
                                e.preventDefault(); e.stopPropagation();
                                setEffort(lvls[Math.max(0, idx - 1)]);
                              }
                            }}
                            onPointerDown={(e) => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); pick(e); }}
                            onPointerMove={(e) => { if (e.buttons) pick(e); }}
                          >
                            <div className="ef-fill" style={{ width: `${(idx / (lvls.length - 1)) * 100}%` }} />
                            {lvls.map((lvl, i) => (
                              <span key={lvl} className={`ef-dot ${i === lvls.length - 1 ? "last" : ""}`}
                                style={{ left: `${(i / (lvls.length - 1)) * 100}%` }} />
                            ))}
                            <div className="ef-thumb" style={{ left: `${(idx / (lvls.length - 1)) * 100}%` }} />
                          </div>
                        </div>
                      );
                    })()}
                  </div>}
                  <div className={`model-list ${menuProvider === "opencode" ? "has-search" : ""}`}>
                    <div className="model-list-head">
                      <MenuTitle value={menuInfo?.kind === "api" && !menuInfo.ok
                        ? <small>{t("settings.key-missing")}</small>
                        : splitModelLabel(modelButtonLabel).name}>
                        <ProviderIcon provider={menuProvider} size={12} /> {menuInfo?.label ?? menuProvider}
                      </MenuTitle>
                    </div>
                    {menuProvider === "opencode" && (
                      <Field className="model-search-field">
                        <FieldLabel className="tw:sr-only">{t("settings.model-search")}</FieldLabel>
                        <InputGroup>
                          <InputGroupInput
                            type="search"
                            value={modelQuery}
                            placeholder={t("settings.model-search")}
                            aria-label={t("settings.model-search")}
                            onChange={(event) => setModelQuery(event.target.value)}
                          />
                          <InputGroupAddon align="inline-end">
                            <SearchIcon />
                          </InputGroupAddon>
                        </InputGroup>
                      </Field>
                    )}
                    <div className="model-options">
                    <div className="cm-card">
                    {menuProvider === "antigravity"
                      ? groupAntigravityModels(menuModels, (m) => modelLabel(m, menuProvider)).map((section, index, sections) => (
                          <Fragment key={section.group}>
                            {sections.length > 1 && (
                              <div className={`mp-hd${index > 0 ? " mp-hd-next" : ""}`}>
                                <MenuTitle>{t(section.group === "claude-gpt" ? "chat.model-group-claude-gpt" : "chat.model-group-gemini")}</MenuTitle>
                              </div>
                            )}
                            {section.models.map((m) => {
                              const key = menuProvider + ":" + m.id;
                              const baseModelId = resolvedModelId(menuProvider, m.id);
                              const active = provider === menuProvider && activeModelId === baseModelId;
                              const fav = favModels.includes(key);
                              return (
                                <div key={key} className={`mp-item model-row ${active ? "active" : ""}`}>
                                  <RowButton
                                    role="menuitemradio"
                                    aria-checked={active}
                                    className="mp-row-main"
                                    onClick={() => {
                                      setModel(baseModelId);
                                      setEffort(effortFor(menuProvider, baseModelId));
                                      setMenuOpen(false);
                                    }}
                                  >
                                    <MenuRadio on={active} />
                                    <span title={m.id || undefined}>{modelLabel(m, menuProvider)}</span>
                                  </RowButton>
                                  <span className="mp-end">
                                    {m.id && (
                                      <Toggle
                                        className={`mp-star ${fav ? "on" : ""}`}
                                        pressed={fav}
                                        aria-label={fav ? t("action.remove-favorite") : t("action.add-favorite")}
                                        title={fav ? t("action.remove-favorite") : t("action.add-favorite")}
                                        onClick={(e) => e.stopPropagation()}
                                        onPressedChange={() => toggleFavModel(key)}
                                      >
                                        <MenuStar on={fav} />
                                      </Toggle>
                                    )}
                                  </span>
                                </div>
                              );
                            })}
                          </Fragment>
                        ))
                      : (() => {
                          const favCount = !normalizedQuery
                            ? menuModels.filter((m) => favModels.includes(`${menuProvider}:${m.id}`)).length
                            : 0;
                          const showFavHeaders = favCount > 0 && favCount < menuModels.length;
                          return menuModels.map((m, idx) => {
                            const key = menuProvider + ":" + m.id;
                            const baseModelId = resolvedModelId(menuProvider, m.id)
                              || (menuProvider === "claude" ? "claude-sonnet-5-6" : "");
                            const selectedModelId = menuProvider === "claude" && !baseModelId.endsWith("[1m]")
                              ? `${baseModelId}[1m]`
                              : baseModelId;
                            const sansFenetre = (id: string) => id.replace(/\[1m\]$/, "");
                            const active = provider === menuProvider && sansFenetre(activeModelId) === sansFenetre(selectedModelId);
                            const fav = favModels.includes(key);
                            return (
                              <Fragment key={key}>
                                {showFavHeaders && idx === 0 && (
                                  <div className="mp-hd">
                                    <MenuTitle>{t("chat.model-group-favorites")}</MenuTitle>
                                  </div>
                                )}
                                {showFavHeaders && idx === favCount && (
                                  <div className="mp-hd mp-hd-next">
                                    <MenuTitle>{t("chat.model-group-other")}</MenuTitle>
                                  </div>
                                )}
                                <div className={`mp-item model-row ${active ? "active" : ""}`}>
                                  <RowButton
                                    role="menuitemradio"
                                    aria-checked={active}
                                    className="mp-row-main"
                                    onClick={() => {
                                      setModel(selectedModelId);
                                      setEffort(effortFor(menuProvider, selectedModelId));
                                      setMenuOpen(false);
                                    }}
                                  >
                                    <MenuRadio on={active} />
                                    <span title={m.id || undefined}>{modelLabel(m, menuProvider)}</span>
                                  </RowButton>
                                  <span className="mp-end">
                                    {m.id && (
                                      <Toggle
                                        className={`mp-star ${fav ? "on" : ""}`}
                                        pressed={fav}
                                        aria-label={fav ? t("action.remove-favorite") : t("action.add-favorite")}
                                        title={fav ? t("action.remove-favorite") : t("action.add-favorite")}
                                        onClick={(e) => e.stopPropagation()}
                                        onPressedChange={() => toggleFavModel(key)}
                                      >
                                        <MenuStar on={fav} />
                                      </Toggle>
                                    )}
                                  </span>
                                </div>
                              </Fragment>
                            );
                          });
                        })()}
                    {!menuModels.length && (
                      <p className="model-no-match">{t("settings.model-no-match")}</p>
                    )}
                    </div>
                    {menuProvider === "claude" && (
                      <>
                        <div className="mp-hd"><MenuTitle>{t("chat.context-window")}</MenuTitle></div>
                        <div className="cm-seg">
                        {[
                          { id: "200k", label: t("chat.context-200k"), on: provider === "claude" && !activeModelId.includes("[1m]") },
                          { id: "1m", label: "1M", on: provider === "claude" && activeModelId.includes("[1m]") },
                        ].map((ctx) => (
                          <RowButton key={ctx.id} role="menuitemradio" aria-checked={ctx.on}
                            className="mp-item model-row cm-seg-item"
                            onClick={() => {
                              if (ctx.id === "1m" && !activeModelId.includes("[1m]")) {
                                setModel(activeModelId + "[1m]");
                              } else if (ctx.id === "200k" && activeModelId.includes("[1m]")) {
                                setModel(activeModelId.replace(/\[1m\]$/, ""));
                              }
                            }}>
                            <span>{ctx.label}</span>
                          </RowButton>
                        ))}
                        </div>
                      </>
                    )}
                    {menuProvider === "opencode" && (
                      <>
                        <RowButton
                          className="mp-item model-row model-manage-row cm-foot"
                          disabled={scanningOpenCode}
                          onClick={() => {
                            if (wsSend({ type: "providerStatus", refresh: true, provider: "opencode" })) {
                              setScanningOpenCode(true);
                            }
                          }}
                        >
                          <span>{scanningOpenCode ? t("chat.scanning-models") : t("chat.scan-models")}</span>
                          <RotateCwIcon size={12} aria-hidden="true" />
                        </RowButton>
                        {!menuInfo.models.some((id) => id.startsWith("opencode-go/")) && (
                          <RowButton
                            className="mp-item model-row model-manage-row cm-foot"
                            onClick={() => {
                              setMenuOpen(false);
                              launchAgentSetupCommand("opencode", OPENCODE_GO_LOGIN_COMMAND, "login", "models");
                            }}
                          >
                            <span>{t("chat.connect-opencode-go")}</span>
                            <MenuChevron />
                          </RowButton>
                        )}
                        {p.onOpenModelSettings && (
                          <RowButton
                            className="mp-item model-row model-manage-row cm-foot"
                            onClick={() => {
                              setMenuOpen(false);
                              p.onOpenModelSettings?.();
                            }}
                          >
                            <span>{t("chat.manage-models")}</span>
                            <MenuChevron />
                          </RowButton>
                        )}
                      </>
                    )}
                    </div>
                  </div>
                </PopoverContent>
              );
            })()}
              <PopoverTrigger
                render={
                  <RowButton ref={effortBtnRef} className={`mp-btn mp-model ${effortLevels.length >= 2 || provider === "codex" ? "mp-effort" : ""}`} title={`${t("chat.model-title")} · ${modelButtonLabel} · ${effortTitle}`}>
                    <span className={`mp-model-label ${!model ? "mp-dim" : ""}`}>
                      {splitModelLabel(modelButtonLabel).route && <span className="mp-route">{splitModelLabel(modelButtonLabel).route}</span>}
                      <span className="mp-name">{splitModelLabel(modelButtonLabel).name}</span>
                    </span>
                    {effortLevels.length >= 2 && <span className="mp-effort-sum">{effortSummary}</span>}
                    <ChevronDownIcon data-icon="inline-end" aria-hidden="true" />
                  </RowButton>
                }
              />
              {effortOpen && (effortLevels.length >= 2 || provider === "codex") && (
                <PopoverContent
                  plain
                  side="top"
                  align="end"
                  sideOffset={8}
                  className="composer-menu cm-panel mp-menu effort-menu"
                  ref={effortMenuRef}
                  initialFocus={(interaction) => interaction === "keyboard" ? effortTrackRef.current : false}
                  aria-label={effortTitle}
                >
                  <div className="ef-block">
                    {/* Variante C (2026-11-09) : titre + valeur en vigueur,
                        la jauge dans un encart, Fast et le modèle en rangées. */}
                    <div className="ef-header">
                      <div className="ef-heading ef-title">
                        <MenuTitle value={<>
                          <b key={effort} className="ef-label">{effortSummary}</b>
                          {effortIsDefault && effort !== "" && <span className="ef-default">{t("chat.effort-default")}</span>}
                        </>}>{effortTitle}</MenuTitle>
                      </div>
                      <IconButton className={`ef-reset ${effortIsDefault && !fastMode ? "ef-reset-idle" : ""}`} size="s" label={t("chat.effort-reset")}
                        title={t("chat.effort-reset")} onClick={() => {
                          if (effortLevels.length) setEffort(effortDefault);
                          setFastMode(false);
                        }}>
                        <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
                      </IconButton>
                    </div>
                    {effortLevels.length >= 2 && <div className="cm-card ef-card">
                    <div
                      ref={effortTrackRef}
                      className={`ef-track ${effortHasUltra ? "ef-has-ultra" : ""}`}
                      role="slider"
                      tabIndex={0}
                      aria-label={effortTitle}
                      aria-valuemin={0}
                      aria-valuemax={effortLevels.length - 1}
                      aria-valuenow={effortIndex}
                      aria-valuetext={effortSummary}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowRight" || e.key === "ArrowUp") {
                          e.preventDefault();
                          e.stopPropagation();
                          setEffort(effortLevels[Math.min(effortLevels.length - 1, effortIndex + 1)]);
                        } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
                          e.preventDefault();
                          e.stopPropagation();
                          setEffort(effortLevels[Math.max(0, effortIndex - 1)]);
                        }
                      }}
                      onPointerDown={(e) => {
                        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                        const index = effortIndexAt(e.currentTarget, e.clientX);
                        setEffortHover(null);
                        if (effortLevels[index] !== effort) setEffort(effortLevels[index]);
                      }}
                      onPointerMove={(e) => {
                        const index = effortIndexAt(e.currentTarget, e.clientX);
                        if (!e.buttons) {
                          setEffortHover(index === effortIndex ? null : index);
                          return;
                        }
                        if (effortLevels[index] !== effort) setEffort(effortLevels[index]);
                      }}
                      onPointerLeave={() => setEffortHover(null)}
                    >
                      {effortLevels.map((level, index) => {
                        const ultra = effortHasUltra && index === effortLevels.length - 1;
                        const on = ultra ? effortIsUltra : index <= effortLitUpTo;
                        // survol : aperçu à 38 % des segments que le clic allumerait
                        const preview = effortHover !== null && !on && (ultra
                          ? effortHover === index
                          : index <= effortHover && !(effortHasUltra && effortHover === effortLevels.length - 1));
                        return (
                          <span
                            key={level}
                            data-ef-index={index}
                            className={`ef-seg ${ultra ? "ef-seg-ultra" : ""} ${on ? "on" : ""} ${preview ? "preview" : ""} ${index === effortIndex ? "cur" : ""} ${index === effortHover ? "hov" : ""}`}
                            style={{
                              transitionDelay: `${effortSegDelay(index)}ms`,
                              // rampe de transparence : pâle au départ, plein au palier choisi
                              ["--ef-alpha" as string]: `${ultra ? 100 : Math.round(35 + 65 * (index + 1) / (effortLitUpTo + 1))}%`,
                            }}
                          />
                        );
                      })}
                    </div>
                    <div className="ef-scale" aria-hidden="true">
                      <span>{effortLabels[effortLevels[0]] ?? effortLevels[0]}</span>
                      {(() => {
                        const last = effortLevels[effortLevels.length - (effortHasUltra ? 2 : 1)];
                        return <span>{effortLabels[last] ?? last}</span>;
                      })()}
                      {effortHasUltra && <span>{effortLabels[effortLevels[effortLevels.length - 1]] ?? effortLevels[effortLevels.length - 1]}</span>}
                    </div>
                    </div>}
                  </div>
                  {provider === "codex" ? (
                    <Tooltip placement="top" label={tierHint}>
                      <Toggle size="sm" className="tier-toggle ef-fast mp-item cm-switch-row" pressed={tierValue === "priority"}
                        disabled={!tierSupported} aria-label={t("chat.service-tier-fast")}
                        onPressedChange={setFastMode}>
                        <ZapIcon data-icon="inline-start" aria-hidden="true" /><span>{t("composer.fast-mode")}</span><MenuSwitch />
                      </Toggle>
                    </Tooltip>
                  ) : null}
                  <RowButton className="ef-model-link mp-item cm-foot" title={t("chat.model-title")}
                    onClick={() => { setEffortOpen(false); setEffortHover(null); setMenuOpen(true); }}>
                    <ProviderIcon provider={provider} size={12} />
                    <span>{modelButtonLabel}</span>
                    <MenuChevron />
                  </RowButton>
                </PopoverContent>
              )}
              </Popover>
          </span>
          {!tiny && micNode}
          {/* Temps du TOUR : une seule place, à côté du bouton qui l'arrête.
              Les rangées du fil ne portent que la durée de leur action. */}
          {!folded && clockNode}
          {p.workingSince != null ? (
            p.hasContent ? (
              <Tooltip
                placement="top-end"
                contentClassName="follow-up-tooltip"
                label={(
                  <span className="follow-up-tooltip-grid">
                    <span>{followUpLabel(preferredFollowUpMode)}</span>
                    <Kbd>{t("shortcut.enter")}</Kbd>
                    {alternateFollowUpMode ? (
                      <>
                        <span>{followUpLabel(alternateFollowUpMode)}</span>
                        <Kbd>⌘ {t("shortcut.enter")}</Kbd>
                      </>
                    ) : null}
                  </span>
                )}
              >
                <Button
                  type="submit"
                  variant="secondary"
                  className={`send follow-up-submit follow-up-${preferredFollowUpMode}`}
                  disabled={p.disabled || !p.hasContent}
                  aria-label={followUpLabel(preferredFollowUpMode)}
                >
                  <ArrowUpIcon data-icon="inline-start" aria-hidden="true" />
                </Button>
              </Tooltip>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="send stop"
                disabled={p.disabled}
                title={t("action.interrupt")}
                aria-label={t("action.interrupt")}
                onClick={p.onStop}
              >
                <SquareIcon data-icon="inline-start" aria-hidden="true" />
              </Button>
            )
          ) : (
            <Button
              type="submit"
              variant="secondary"
              className="send"
              disabled={p.disabled || !p.hasContent}
              title={t("action.send")}
            >
              <ArrowUpIcon data-icon="inline-start" aria-hidden="true" />
            </Button>
          )}
        </div>
    </>
  );
}

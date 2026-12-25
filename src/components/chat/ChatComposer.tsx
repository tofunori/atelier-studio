// ChatComposer (plan 015, slice 5 ; API regroupée en revue — correction 3) :
// orchestration du composer. Composition pure — tout l'état vit chez Chat,
// passé en QUELQUES bundles typés par domaine (au lieu de ~50 props à plat) :
// input · model · menus · catalog · context · host.
import React, { useEffect, useLayoutEffect, useRef, type MutableRefObject } from "react";
import { t } from "../../lib/i18n";
import { ProviderInfo } from "../../lib/providers";
import { ContextShelf, type ShelfAttachment } from "./ContextShelf";
import type { LiveContextBinding } from "./LiveContextEye";
import type { Mark } from "../../lib/annotations";
import { type KbBinding } from "./KbPicker";
import type { Consigne, ConsigneDuFil } from "../../lib/consignes";
import type { Specialiste } from "../../lib/specialistes";
import { SuggestionsList, PromptTextarea, type Suggestion } from "./PromptInput";
import { ComposerControls } from "./ComposerControls";
import { GoalBar, GoalGlyph, type GoalInfo } from "./GoalBar";
import { InputGroup, InputGroupAddon } from "../shadcn/input-group";
import { Input } from "../shadcn/input";
import { Field, FieldLabel } from "../shadcn/field";
import { ButtonGroup } from "../shadcn/button-group";
import { Button } from "../ui/Button";
import { parseNativeSlashCommand, permissionModeFromSlash } from "../../lib/slashCommands";
import { modePourFournisseur } from "./modeApresPlan";
import type { FollowUpMode } from "../../lib/chatDraftStore";
import type { GrantId, PermissionGrants } from "../../lib/ws";
import { sendMotion } from "../../lib/chat/sendMotion";
import { codexSupportsFastMode } from "../../lib/modelCatalog";
import { useComposerDictation } from "./useComposerDictation";
import { ComposerDictationBar } from "./ComposerDictationBar";
import { useAwaitedImages } from "../../hooks/useAwaitedImages";

type ModelEntry = { id: string; label: string };
type Dispatch<T> = React.Dispatch<React.SetStateAction<T>>;

/** Saisie et suggestions. */
export type ComposerInput = {
  text: string;
  setText: Dispatch<string>;
  taRef: MutableRefObject<HTMLTextAreaElement | null>;
  /** Le popover d'annotation demande l'envoi via requestSubmit() : la
   *  résolution du mode de suivi et du niveau de service reste ici. */
  formRef?: MutableRefObject<HTMLFormElement | null>;
  suggestions: Suggestion[];
  selIdx: number;
  setSelIdx: Dispatch<number>;
  applySuggestion: (s: Suggestion) => void;
  commands: { name: string; source: string }[];
  onPasteImage: (image: File) => void;
  onPasteText: (text: string) => void;
};

/** Sélection provider / modèle / effort / permissions. */
export type ComposerModel = {
  provider: string;
  setProvider: (v: string) => void;
  model: string;
  setModel: Dispatch<string>;
  effort: string;
  setEffort: (v: string) => void;
  /** Niveau de service Codex : `true` = Fast (service_tier priority). */
  fastMode: boolean;
  setFastMode: (v: boolean) => void;
  permissionMode: string;
  /** Le mode que montre le champ, pour les messages qui partiront. */
  setPermissionMode: Dispatch<string>;
  /** Le mode du chat, appliqué aussi à la réponse en cours. */
  choosePermissionMode: (mode: string) => void;
  permissionGrants?: PermissionGrants;
  forgetGrant?: (grant: GrantId) => void;
};

/** États d'ouverture des menus/popovers + éditeur d'objectif. */
export type ComposerMenus = {
  plusOpen: boolean;
  setPlusOpen: Dispatch<boolean>;
  menuOpen: boolean;
  setMenuOpen: Dispatch<boolean>;
  effortOpen: boolean;
  setEffortOpen: Dispatch<boolean>;
  goalOpen: boolean;
  setGoalOpen: Dispatch<boolean>;
  goalText: string;
  setGoalText: Dispatch<string>;
};

/** Catalogues et helpers de résolution modèle/effort (closures Chat). */
export type ComposerCatalog = {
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
  attachFiles: () => void;
};

/** Contexte joint (ContextShelf). */
export type ComposerContextBundle = {
  attachments: ShelfAttachment[];
  onRemoveAttachment: (index: number) => void;
  onEditNote?: (index: number, note: string) => void;
  onOpenPaste: (paste: { name: string; text: string }) => void;
  projectRoot?: string | null;
  annotations?: Mark[];
  onRemoveAnnotation?: (text: string) => void;
  onEditAnnotation?: (text: string, note: string) => void;
  onClearAnnotations?: () => void;
  /** œil du contexte vivant (barre du bas) */
  liveContext?: LiveContextBinding;
};

/** Base de connaissances (plan 049 T3) — attache par conversation. */
export type ComposerKbBundle = KbBinding;

/** État hôte : envoi, usage, disabled, réglages par défaut. */
export type ComposerHost = {
  usage: { context: number; output: number; cost: number | null; turns: number | null; window?: number | null } | null;
  disabled: boolean;
  workingSince: number | null;
  onStop: () => void;
  /** `false` : rien n'a été pris, le texte reste dans le champ. */
  onSubmit: (prompt: string, provider: string, model: string, effort: string, permissionMode: string, mode: "steer" | "queue", fastMode: boolean, isolatedAttachments?: []) => boolean | void;
  followUpMode: FollowUpMode;
  onFollowUpModeChange?: (mode: FollowUpMode) => void;
  /** `false` : rien n'est parti. */
  onGoal?: (action: "set" | "clear", objective?: string, status?: "active" | "paused") => boolean | void;
  /** goal Codex actif (dernier événement goal non-cleared) — pilote la barre épinglée */
  activeGoal?: GoalInfo | null;
  defaults: {
    autoReview?: { enabled: boolean };
    /** Mode de permission par défaut (Settings) : repli de la sortie du mode Plan. */
    defaultPermissionMode?: string;
    providerOrder?: string[];
    hiddenProviders?: string[];
    /** Catalogue des consignes de réponse (plan 2026-09-01) — Settings.consignes. */
    consignes?: Consigne[];
    /** Spécialistes (plan specialistes-2026-10-18) — Settings.specialistes. */
    specialistes?: Specialiste[];
  };
  onOpenModelSettings?: () => void;
  // consigne de réponse du fil actif (plan 2026-09-01) — copie portée par le fil
  consigneDuFil: ConsigneDuFil | null;
  onChoisirConsigne: (choix: ConsigneDuFil | null) => void;
  onOuvrirReglagesConsignes: (section?: string) => void;
  /** Noyau Python persistant du fil (chantier 5) ; absent sans fil actif. */
  kernel?: { on: boolean };
};

export function ChatComposer(props: {
  scopeKey?: string;
  input: ComposerInput;
  model: ComposerModel;
  menus: ComposerMenus;
  catalog: ComposerCatalog;
  context: ComposerContextBundle;
  host: ComposerHost;
  kb?: ComposerKbBundle;
}) {
  const { input, model, menus, catalog, context, host, kb } = props;
  const { text, setText } = input;
  const pendingDictationSubmit = useRef(false);
  const dictation = useComposerDictation({
    text, setText, taRef: input.taRef,
    scopeKey: props.scopeKey ?? "composer", disabled: host.disabled,
  });
  const { goalOpen, goalText, setGoalText, setGoalOpen } = menus;
  const hasContent = Boolean(text.trim()) || context.attachments.length > 0
    || (context.annotations?.length ?? 0) > 0;
  // `goalOpen` déplie l'éditeur tant qu'aucun objectif n'est fixé, puis les
  // détails de la barre. Passer de l'un à l'autre referme.
  const goalSet = Boolean(host.activeGoal && host.onGoal);
  const goalPanel = useRef({ scope: props.scopeKey, goalSet });
  useLayoutEffect(() => {
    const before = goalPanel.current;
    goalPanel.current = { scope: props.scopeKey, goalSet };
    if (before.scope === props.scopeKey && before.goalSet !== goalSet) setGoalOpen(false);
  }, [props.scopeKey, goalSet, setGoalOpen]);

  // reconstruit le contrat plat attendu par ComposerControls à partir des
  // bundles — plumbing local, aucune logique
  const controlsProps = {
    dictation,
    hasContent,
    ...model, ...menus, ...catalog, ...host,
    kb,
    liveContext: context.liveContext,
    scopeKey: props.scopeKey,
  };

  function resolvedFollowUpMode(): FollowUpMode {
    const capabilities = catalog.providerInfo(model.provider)?.capabilities;
    const queueSupported = capabilities?.queue !== false;
    const steeringSupported = capabilities?.steering !== false;
    if (host.followUpMode === "steer" && steeringSupported) return "steer";
    if (queueSupported) return "queue";
    return "steer";
  }

  function alternateFollowUpMode(): FollowUpMode {
    const capabilities = catalog.providerInfo(model.provider)?.capabilities;
    const preferred = resolvedFollowUpMode();
    if (preferred === "queue" && capabilities?.steering !== false) return "steer";
    if (preferred === "steer" && capabilities?.queue !== false) return "queue";
    return preferred;
  }

  /** Niveau de service réellement envoyé : la préférence Fast du fil ne part
   * que si le provider ET le modèle courants l'exposent. Le choix reste
   * mémorisé tel quel, donc réactivé dès qu'un modèle compatible revient. */
  function effectiveFastMode(): boolean {
    return model.provider === "codex"
      && model.fastMode
      && codexSupportsFastMode(catalog.resolvedModelId(model.provider, model.model));
  }

  const awaitsImages = useAwaitedImages(props.scopeKey ?? null, context.attachments, submit);

  function submit(mode: FollowUpMode, value = text) {
    dictation.cancel();
    const prompt = value.trim();
    if (!prompt && context.attachments.length === 0 && (context.annotations?.length ?? 0) === 0) return;
    if (awaitsImages(mode)) return;
    const command = parseNativeSlashCommand(prompt);
    if (command?.name === "model") {
      const requested = command.args.toLowerCase();
      const match = requested
        ? catalog.modelsFor(model.provider).find((entry) =>
            entry.id.toLowerCase() === requested || entry.label.toLowerCase() === requested)
        : null;
      if (match) {
        model.setModel(match.id);
        model.setEffort(catalog.effortFor(model.provider, match.id));
      } else {
        menus.setEffortOpen(false);
        menus.setMenuOpen(true);
      }
      setText("");
      return;
    }
    if (command?.name === "permissions") {
      const requested = permissionModeFromSlash(command.args);
      const permitted = catalog.providerInfo(model.provider)?.capabilities?.permissionModes;
      if (requested) model.choosePermissionMode(modePourFournisseur(requested, permitted));
      else requestAnimationFrame(() => {
        document.querySelector<HTMLButtonElement>(".composer .custom-select-trigger")?.click();
      });
      setText("");
      return;
    }
    // `/goal` seul : son éditeur, ou ses détails. Ailleurs que chez Codex, la
    // CLI répond elle-même à la commande.
    if (command?.name === "goal" && !command.args && host.onGoal
      && (catalog.providerInfo(model.provider)?.capabilities?.goals ?? model.provider === "codex")) {
      setGoalOpen(true);
      setText("");
      return;
    }
    const waits = mode === "queue" && host.workingSince != null;
    // « B · Envol » : retenir d'où part le texte avant que le champ se vide.
    // Une relance mise en file reste dans le composeur : pas de bulle, pas de
    // vol (un envoi armé sans bulle expire seul, ex. /plan sans texte).
    if (!waits) sendMotion()?.armSendFlight(input.formRef?.current);
    if (command?.name === "plan") {
      // Un plan qui attend son tour ne change pas la réponse en cours.
      if (waits && command.args) model.setPermissionMode("plan");
      else model.choosePermissionMode("plan");
      if (command.args
        && host.onSubmit(command.args, model.provider, model.model, model.effort, "plan", mode, effectiveFastMode()) === false) return;
      setText("");
      return;
    }
    if (host.onSubmit(value, model.provider, model.model, model.effort, model.permissionMode, mode, effectiveFastMode()) === false) return;
    setText("");
  }

  /** L'éditeur d'objectif envoie `/goal …` comme s'il était tapé, sans toucher
   * au message qui s'écrit dans le champ. */
  function submitGoal() {
    const objective = goalText.trim();
    if (objective && host.onSubmit(`/goal ${objective}`, model.provider, model.model, model.effort, model.permissionMode,
      host.workingSince != null ? resolvedFollowUpMode() : "steer", effectiveFastMode(), []) === false) return;
    setGoalOpen(false);
    setGoalText("");
  }

  // A gallery annotation can be submitted alone, preserving the current draft
  // and dictation. Resolve provider/follow-up preferences in the composer.
  useEffect(() => {
    const form = input.formRef?.current;
    if (!form) return;
    const sendContext = (event: Event) => {
      const send = (event as CustomEvent).detail?.send;
      if (typeof send !== "function" || host.disabled) return;
      send(model.provider, model.model, model.effort, model.permissionMode,
        host.workingSince != null ? resolvedFollowUpMode() : "steer", effectiveFastMode());
    };
    form.addEventListener("atelier-submit-context", sendContext);
    return () => form.removeEventListener("atelier-submit-context", sendContext);
  });

  async function requestSubmit(mode: FollowUpMode) {
    if (pendingDictationSubmit.current) return;
    if (!dictation.active) { submit(mode); return; }
    pendingDictationSubmit.current = true;
    const value = await dictation.finish();
    pendingDictationSubmit.current = false;
    // Cancellation, errors and changing chats invalidate a pending send.
    if (value !== null) submit(mode, value);
  }

  return (
      <form
        data-tour="composer"
        className={`composer${host.activeGoal && host.onGoal ? " has-goal" : ""}`}
        ref={input.formRef}
        onKeyDownCapture={(event) => {
          if (event.key === "Escape" && dictation.active) {
            event.preventDefault();
            event.stopPropagation();
            dictation.stop();
          }
        }}
        onSubmit={(ev) => {
          ev.preventDefault();
          void requestSubmit(host.workingSince != null ? resolvedFollowUpMode() : "steer");
        }}
      >
        {host.activeGoal && host.onGoal && (
          // une par conversation : l'objectif qu'on corrige ne passe pas au suivant
          <GoalBar key={props.scopeKey} goal={host.activeGoal} working={host.workingSince != null}
            open={goalOpen} onOpen={setGoalOpen} onGoal={host.onGoal} onStop={host.onStop} />
        )}
        <InputGroup className="composer-input-group">
          {goalOpen && !goalSet && (
            <Field className="goal-editor" onClick={(ev) => ev.stopPropagation()}>
              <div className="goal-editor-head">
                <GoalGlyph />
                <FieldLabel className="goal-editor-title">{t("goal.editor-title")}</FieldLabel>
                <span className="goal-editor-hint">{t("goal.editor-hint")}</span>
              </div>
              <Input
                autoFocus
                value={goalText}
                onChange={(ev) => setGoalText(ev.target.value)}
                placeholder={t("goal.placeholder")}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter" && !ev.nativeEvent.isComposing) {
                    ev.preventDefault();
                    submitGoal();
                  }
                  if (ev.key === "Escape") setGoalOpen(false);
                }}
              />
              <ButtonGroup className="goal-editor-actions">
                <Button type="button" variant="ghost" className="ghost" onClick={() => setGoalOpen(false)}>{t("action.cancel")}</Button>
                <Button type="button" variant="ghost" className="ghost goal-bar-save" onClick={submitGoal}>{t("goal.set")}</Button>
              </ButtonGroup>
            </Field>
          )}
          <SuggestionsList suggestions={input.suggestions} selIdx={input.selIdx} applySuggestion={input.applySuggestion} />
          <ContextShelf
            key={props.scopeKey ?? "composer"}
            attachments={context.attachments}
            annotations={context.annotations}
            onRemoveAnnotation={context.onRemoveAnnotation}
            onEditAnnotation={context.onEditAnnotation}
            onEditNote={context.onEditNote}
            fieldRef={input.taRef}
            onClearAnnotations={context.onClearAnnotations}
            onRemoveAttachment={context.onRemoveAttachment}
            onOpenPaste={context.onOpenPaste}
            projectRoot={context.projectRoot}
          />
          {/* plan 050 : plus de pilules KB au-dessus du champ — le badge du
              livre porte le compte, son survol les titres, la méta sous
              chaque message la trace ; les pilules éphémères (citations,
              images) restent dans le ContextShelf ci-dessus. */}
          <PromptTextarea
            text={input.text}
            setText={(next) => { dictation.cancel(); input.setText(next); }}
            taRef={input.taRef}
            suggestions={input.suggestions}
            selIdx={input.selIdx}
            setSelIdx={input.setSelIdx}
            applySuggestion={(suggestion) => { dictation.cancel(); input.applySuggestion(suggestion); }}
            commands={input.commands}
            workingSince={host.workingSince}
            disabled={host.disabled}
            onStop={host.onStop}
            onAlternateSubmit={host.workingSince != null ? () => { void requestSubmit(alternateFollowUpMode()); } : undefined}
            onPasteImage={input.onPasteImage}
            onPasteText={input.onPasteText}
          />
          <InputGroupAddon align="block-end" className="composer-input-actions">
            {dictation.active ? (
              <ComposerDictationBar phase={dictation.phase} levels={dictation.levels}
                hasContent={hasContent} disabled={host.disabled} onDiscard={dictation.discard} onStop={dictation.stop}
                sendLabel={t(host.workingSince != null
                  ? resolvedFollowUpMode() === "queue" ? "action.queue" : "action.steer" : "action.send")} />
            ) : <ComposerControls {...controlsProps} />}
          </InputGroupAddon>
        </InputGroup>
      </form>
  );
}

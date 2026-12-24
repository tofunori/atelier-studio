import {
  ensureSidecarInfo,
  invalidateSidecarInfo,
  refreshSidecarInfo,
} from "./sidecarInfo";
import { markBootMetric } from "./bootMetrics";
import type { ConsigneDuFil } from "./consignes";
import type { TurnContext } from "./turnContext";
import type { LiveContext, LiveContextTrace } from "./liveContext";

/** Metadata harnais (plan 025, schema v1) portée par tout événement sidecar durable. */
export type HarnessEventMeta = {
  schemaVersion: 1;
  eventId: string;
  provider: string;
  threadId: string;
  turnId: string;
  messageId?: string;
  itemId?: string;
  nativeThreadId?: string;
  nativeTurnId?: string;
  sequence: number;
  ts: number;
  durable: boolean;
  origin: "provider" | "atelier" | "legacy-import";
};

/** Metadata provisoire d'un événement optimiste local — remplacée par l'ack sidecar. */
export type ProvisionalEventMeta = { provisional: true; messageId: string };

type FilePreview = { path: string; oldText: string; newText: string };

// meta par intersection : une seule déclaration pour toutes les branches de l'union
type AgentEventBody =
  | { kind: "user"; text: string; label?: string;
      context?: TurnContext;
      /* pastes locaux = texte complet ; restaurés (UserDisplayEvent archivé) = name+lines,
         plus le texte depuis 2026-09-14 — les archives antérieures n'en ont pas */
      pastes?: { name: string; text?: string; lines?: number }[];
      /* sources KB attachées AU MOMENT de l'envoi (plan 049) — méta fidèle à l'historique */
      kb?: { count: number; titles: string[] };
      /* toutes les images du message, aperçu compris tant que l'app est ouverte */
      images?: SentImage[];
      /* fichiers image donnés à l'agent : la seule trace des images dans les
         archives d'avant le 2026-12-23 et dans les messages de l'iPhone */
      imagePaths?: string[];
      /* cartes « article » des pièces jointes (2026-11-02), alignées sur `label` */
      files?: ChatFileRef[];
      /* contexte vivant parti avec le message (trace serveur, sans le texte) */
      liveContext?: LiveContextTrace; ts?: number }
  /* `glued` : identités des morceaux recollés dans cette rangée. Posé par le
     réducteur, jamais par le serveur : un historique relu ne les remet pas. */
  | { kind: "text"; text: string; glued?: string[]; ts?: number }
  | { kind: "delta"; text: string; ts?: number }
  | { kind: "thinking_delta"; text: string; ts?: number }
  /** progression de réflexion quand le CLI caviarde le texte (headless ≥2.1.8) :
   * seul le COMPTE de segments avance — éphémère, jamais journalisé */
  | { kind: "thinking_progress"; count: number; ts?: number }
  /* `startedAt` : l'heure du premier mot, posée par le serveur quand il a vu la
     pensée s'écrire. Absente des journaux d'avant le 2026-12-24. */
  | { kind: "thinking"; text: string; startedAt?: number; glued?: string[]; ts?: number }
  | { kind: "thinking_live"; text: string; ts?: number }
  | {
      // événement interactif générique (plan 025, step 5) : approvals Codex,
      // request_user_input, MCP elicitation — mises à jour ré-émises avec le
      // MÊME requestId (state answered/declined/expired). answerSummary ne
      // contient JAMAIS de valeur secrète (contrat AGENT_HARNESS_CONTRACT.md).
      kind: "interaction";
      requestId: string;
      interactionType: "approval" | "user_input" | "mcp_elicitation";
      title: string;
      detail?: string;
      urlDomain?: string;
      // approbation à choix dynamiques (Kimi, plan 046) : optionId OPAQUE,
      // rendu dans l'ordre reçu, renvoyé tel quel via { optionId }.
      choices?: InteractionChoice[];
      fields?: {
        id: string;
        question: string;
        header?: string;
        // value : identifiant opaque renvoyé à la place du label (plan 046)
        options?: { label: string; description?: string; value?: string }[];
        allowOther?: boolean;
        /** Plusieurs options cochables (AskUserQuestion) : réponse = libellés joints par « , ». */
        multiSelect?: boolean;
        secret?: boolean;
      }[];
      /** Plan à valider (ExitPlanMode de Claude), en markdown. */
      markdown?: string;
      /** Un refus peut porter une consigne libre, transmise à l'agent. */
      feedback?: boolean;
      /** Pourquoi l'agent demande (decision_reason du CLI, nettoyé). */
      reason?: string;
      /** Demande d'un sous-agent : son action n'a pas de rangée dans le chat. */
      subAgent?: boolean;
      /** Avant/après d'une modification, montré avant d'autoriser. Codex en
       * demande plusieurs à la fois. */
      preview?: FilePreview | FilePreview[];
      state: "pending" | "answered" | "declined" | "expired";
      answerSummary?: string;
      /** Appel d'outil que la demande concerne (tool_use_id de Claude, itemId de Codex). */
      itemId?: string | null;
      /** Copie d'une demande d'un fil lié, montrée dans son parent : la réponse part au nom de ce fil. */
      forThreadId?: string;
      forTitle?: string;
      ts?: number;
    }
  /** Le texte ou la pensée qui s'écrit, redits en entier à qui ouvre la
   * conversation au milieu d'une réponse. `ts` : l'heure du premier morceau. */
  | { kind: "stream_set" | "thinking_set"; text: string; ts?: number }
  | { kind: "streaming"; text: string; ts?: number }
  | { kind: "started"; ts?: number }
  /** Signal de vie. `note` : ce que l'agent dit attendre (« nouvel essai 2/10 »),
   * sur la ligne vivante du tour ; vide, elle l'efface. `tokens` : sortie cumulée
   * du tour. Éphémère, jamais journalisé. */
  | { kind: "heartbeat"; note?: string; elapsedMs?: number; tokens?: number; ts?: number }
  /**
   * L'agent écrit les arguments d'un outil, AVANT le tool_update running : 0,8 s
   * pour une commande, une minute pour un fichier entier. `path` : ce fichier,
   * dès que son nom est écrit. Éphémère — remplacé par le vrai outil.
   */
  | { kind: "drafting"; tool: string; path?: string; ts?: number }
  | {
      kind: "activity";
      id: string;
      phase?: "thinking" | "command" | "search" | "edit" | "tool" | "todo";
      title: string;
      detail?: string;
      status?: "running" | "completed" | "failed";
      steps?: { title: string; detail?: string; status?: "running" | "completed" | "failed"; phase?: string; ts?: number }[];
      ts?: number;
    }
  /** `tone` : avis du CLI (`__notice`) — `warning` pour un échec ou un blocage. */
  | { kind: "tool"; name: string; detail?: string; tone?: "info" | "warning" }
  | { kind: "widget"; id: string; title: string; height: number; ts?: number }
  /** Carte posée par `propose_specialist` (plan specialistes-2026-10-18). */
  | {
      kind: "specialist_proposal";
      id: string;
      proposal: { nom: string; nomCourt: string; role: string; instructions: string; skills: string[]; connecteurs: string[]; replaceId: string | null };
      ts?: number;
    }
  /** Carte posée par `propose_memory` ou par l'extraction de fin de tour
   *  (chantier 3 du plan rattrapage-claude-science). */
  | {
      kind: "memory_proposal";
      id: string;
      origin: "agent" | "extraction";
      proposal: { text: string; replaceId: string | null; replacedText: string | null; projectRoot: string };
      ts?: number;
    }
  /** Calcul proposé par l'agent (chantier 4) : carte Lancer / Refuser, puis
   *  suivi. Une rangée par `jobId`, fusionnée à chaque changement d'état ;
   *  seule la première émission porte `job`. */
  | ComputeJobEventBody
  | {
      kind: "edit";
      projectRoot?: string | null;
      baseSha?: string | null;
      /** oldText/newText : avant/après fournis par le provider (input du tool
       * Edit, contenu d'un Write de fichier nouveau) — diff immédiat sans git */
      files: {
        path: string; add: number | null; del: number | null;
        oldText?: string; newText?: string;
        /** diff unifié (Codex — le protocole ne sépare pas avant/après) */
        unified?: string;
        /** Fichier créé ou supprimé, quand l'agent le dit. */
        change?: "add" | "delete";
        /** Nom d'avant, pour un fichier déplacé. */
        from?: string;
      }[];
      ts?: number;
    }
  | {
      kind: "tool_update";
      id: string;
      name: string;
      output: string;
      status?: string;
      exitCode?: number;
      detail?: string;
      input?: unknown;
      source?: string | null;
      /** Le serveur n'a gardé que le début et la fin d'une longue sortie. Sa
       * taille entière, en octets et en lignes, est alors dite ici. */
      truncated?: boolean;
      outputLength?: number;
      outputLines?: number;
      durationMs?: number;
      /** Premier signe de cet appel (ms epoch) : `ts` suit, lui, le dernier. */
      startedAt?: number;
      /** Activité multi-agent native Codex. Ces champs restent structurés afin
       * que le transcript puisse grouper les agents et suivre leur état. */
      agentActivity?: {
        tool: string;
        senderThreadId?: string | null;
        receiverThreadIds: string[];
        agentsStates: Record<string, { status: string; message?: string | null }>;
        prompt?: string | null;
        model?: string | null;
        reasoningEffort?: string | null;
        agentThreadId?: string | null;
        agentPath?: string | null;
        /** Mission en quelques mots (Claude : `description` de l'outil Agent). */
        description?: string | null;
        /** Lancement de l'agent (ms epoch) et, à la fin, sa durée exacte. */
        startedAt?: number | null;
        durationMs?: number | null;
        activityKind?: "started" | "interacted" | "interrupted" | string;
      };
      ts?: number;
    }
  | { kind: "usage"; usage: { context: number | null; output: number | null; cost: number | null; turns: number | null; window?: number | null }; ts?: number }
  /** active : l'item en cours (TodoWrite in_progress) — rendu accentué */
  | { kind: "todos"; items: { text: string; completed: boolean; active?: boolean }[]; ts?: number }
  | {
      kind: "proposed_plan";
      planId: string;
      markdown: string;
      provider?: string;
      source?: "plan-mode" | string;
      fileName?: string;
      ts?: number;
    }
  | {
      kind: "goal";
      cleared?: boolean;
      goal: {
        objective: string;
        status: "active" | "paused" | "blocked" | "usageLimited" | "budgetLimited" | "complete";
        tokenBudget: number | null;
        tokensUsed: number;
        timeUsedSeconds: number;
        createdAt?: number;
      } | null;
      ts?: number;
    }
  | ({ kind: "done"; ok: boolean; result: string; status?: string } & TurnEndTrace)
  /** `cause` : l'échec vient d'Atelier, son texte se traduit. */
  | ({ kind: "error"; message: string; cause?: "app_closed" } & TurnEndTrace)
  /** Plan 057 — message inter-agents (jamais rendu comme bulle utilisateur). */
  | {
      kind: "agent_message";
      messageId: string;
      direction: "sent" | "received";
      peerThreadId: string;
      peerProvider?: string;
      peerTitle?: string;
      messageKind?: "message" | "report";
      text: string;
      status: "queued" | "delivering" | "delivered" | "paused" | "failed";
      ts?: number;
    };

export type ComputeJobStatus =
  | "proposed" | "launching" | "queued" | "running"
  | "completed" | "failed" | "refused" | "launch_failed" | "cancelled";

export type ComputeJobSpec = {
  host: "mac" | "nas" | "narval" | "rorqual";
  hostLabel: string;
  label: string;
  workDir: string;
  script: string;
  resources?: { cpus?: number | null; gpus?: number | null; mem?: string | null; time?: string | null; account?: string | null; partition?: string | null };
  estimate?: { wallHours?: number | null; cpuHours?: number | null; gpuHours?: number | null };
  purpose?: string;
};

export type ComputeJobEventBody = {
  kind: "compute_job";
  jobId: string;
  status: ComputeJobStatus;
  auto?: boolean;
  updatedAt?: string;
  runId?: string | null;
  remoteId?: string | null;
  logPath?: string | null;
  exitCode?: number | null;
  message?: string | null;
  job?: ComputeJobSpec;
  ts?: number;
  /** Carte recopiée d'un fil délégué (spécialiste) chez son parent. */
  forThreadId?: string;
  forTitle?: string;
};

export type AgentEvent = AgentEventBody & { meta?: HarnessEventMeta | ProvisionalEventMeta };

/** Ce que laisse un tour en finissant : réussi, arrêté ou en échec, l'agent a
 * pu changer des fichiers. Voir `lib/chat/turnEnd.ts`. */
export type TurnEndTrace = {
  /** `true` : l'arrêt a été demandé. Absent : journal d'avant ce champ. */
  stopped?: boolean;
  projectRoot?: string;
  filesChanged?: string[];
  /** ± par fichier contre le snapshot du tour (git numstat côté Rust) —
   * même ensemble de chemins que filesChanged ; null = binaire. */
  fileStats?: { path: string; add: number | null; del: number | null }[];
  checkpoint?: { snapshotSha: string; filesChanged: string[]; endTree?: string | null };
  /** durationMs : temps API préféré au temps mur (Claude, plan phase A) ;
   * permissionDenials : nombre de refus du tour (détail déjà visible
   * par outil via les notes de refus, pas ici). */
  usage?: {
    context: number;
    output: number;
    cost: number | null;
    turns: number | null;
    durationMs?: number;
    permissionDenials?: number;
  };
  ts?: number;
};

/** Choix d'approbation dynamique (Kimi, plan 046) : l'optionId fait
 * l'aller-retour OPAQUE — l'UI affiche `label`, renvoie `optionId` tel quel. */
export type InteractionChoice = {
  optionId: string;
  label: string;
  description?: string;
  kind?: "allow_once" | "allow_always" | "reject_once" | "reject_always";
  /** Ce choix arrête aussi le tour en cours (« Refuser et arrêter »). */
  cancelTurn?: boolean;
};

/** Réponse frontend à un événement interaction — envoyée UNIQUEMENT dans le
 * message WS `interactionResponse` (les valeurs secret n'existent nulle part
 * ailleurs : ni AgentEvent, ni journal, ni logs). */
export type InteractionResponse =
  | { allow: boolean; scope?: "once" | "session"; cancelTurn?: boolean }
  | { optionId: string; cancelTurn?: boolean; message?: string }
  | { answers: Record<string, string> }
  | { action: "accept" | "decline"; content?: Record<string, string> };

/** Bulle user telle qu'archivée par le sidecar : le texte réellement tapé et
 * des attachments structurés (chemins, noms, nombres de lignes) — jamais de
 * data URL ni de contexte injecté (handoff, textes de pièces jointes). Un
 * collage est du contenu de l'utilisateur : son texte s'archive pour que la
 * chip reste ouvrable après restauration (`text` absent = archive d'avant). */
export type UserDisplayEvent = {
  kind: "user";
  text: string;
  ts?: number;
  label?: string;
  pastes?: { name: string; lines: number; text?: string }[];
  images?: Omit<SentImage, "src">[];
  imagePaths?: string[];
  files?: ChatFileRef[];
  liveContext?: LiveContextTrace;
};

/** Image d'un message envoyé. `path` suffit à la revoir après un redémarrage ;
 *  `src`, l'aperçu déjà en main, ne s'archive jamais. `notes` : les badges
 *  numérotés d'une figure annotée. */
export type SentImage = {
  name: string;
  path?: string;
  src?: string;
  notes?: { n: number; text: string }[];
};

/** Pièce jointe d'un message envoyé, rendue en carte « article ». `path` :
 *  fichier local dont la carte lit taille, pages et titre (`fileCards`) ;
 *  `title`/`journal`/`year` : notice déjà connue (référence Zotero). */
export type ChatFileRef = {
  name: string;
  lines?: string;
  path?: string;
  kind?: string;
  title?: string;
  journal?: string;
  year?: string;
  /** Commentaire d'un relecteur (kind "review") : carte du commentaire. */
  review?: import("./reviewSession").ChatReviewRef;
  /** Demande « Proposer » de l'éditeur Word : carte « Réponse à … ». */
  reply?: import("./docxReplyAsk").DocxReplyAsk;
};

/** Ce qu'une personne a permis pour tout un chat, sur une carte : sous
 *  `atelier`, ce qu'Atelier garde pour tout agent ; sous le nom d'un agent, ses
 *  règles à lui, écrites à sa façon. */
export type PermissionGrants = Record<string, { rules?: string[]; directories?: string[] } | undefined>;
/** L'accord que `forgetPermission` retire. */
export type GrantId = { rule: string } | { directory: string };

export type Thread = {
  id: string;
  projectRoot: string;
  /** Managed free-discussion draft, relative to projectRoot. */
  discussionDocument?: string;
  /** Stable UUID used for legacy thread ids that predate managed workspaces. */
  discussionWorkspaceId?: string;
  title: string;
  provider: string;
  sessionId: string | null;
  status: "idle" | "running" | "done";
  updatedAt: string;
  handoff?: {
    sourceThreadId: string;
    sourceProvider: string;
    targetProvider: string;
  };
  /** Plan 057 — relation parent/enfant (sur l'enfant seulement). */
  agentLink?: {
    parentThreadId: string;
    role: "collaborator" | "specialist" | "thread";
    access: "read_write";
    createdAt: string;
    createdBy: "user";
    autoDeliveryLimit: number;
    autoDeliveryUsed: number;
    paused: boolean;
  };
  /** Fil confié par son parent : spécialiste délégué (`specialisteId`) ou
   *  fil de travail lancé par la conversation qui coordonne (`fil`). La
   *  colonne le range sous son parent, sans onglet à lui. */
  delegue?: { specialisteId?: string; fil?: boolean; par?: string } | null;
  /** Quand ce fil enfant a rendu compte à son parent ; effacé à la suite. */
  rapportA?: string | null;
  /** Réglages du chat, dont le mode choisi depuis son dernier message. */
  lastTurn?: { permissionMode?: string };
  /** Quand ce mode a été choisi, au cadenas, sur une carte ou par l'agent (ms). */
  permissionModeAt?: number;
  permissionGrants?: PermissionGrants;
  /** Bifurcation : portée par le fil, jamais par son titre. */
  fork?: {
    parentThreadId: string;
    depth: number;
    forkedAt: string;
  };
  agentContextSeededAt?: string;
  // base de connaissances (plan 049) : sources attachées à la conversation
  kbSourceIds?: string[];
  kbFullContent?: string[];
  /** Consigne de réponse (plan 2026-09-01) — copie {id, texte} portée par le
   *  fil ; `null`/absent = aucune consigne active. */
  consigne?: ConsigneDuFil | null;
  /** Noyau Python persistant (chantier 5) : coupé par défaut. */
  kernelEnabled?: boolean;
  /** Env du dernier noyau lancé dans ce fil. */
  kernelEnv?: string | null;
};

export type AgentMessageEvent = {
  kind: "agent_message";
  messageId: string;
  direction: "sent" | "received";
  peerThreadId: string;
  peerProvider?: string;
  peerTitle?: string;
  messageKind?: "message" | "report";
  text: string;
  status: "queued" | "delivering" | "delivered" | "paused" | "failed";
  meta?: { sequence?: number; eventId?: string; ts?: number };
};

type Handler = (msg: any) => void;

const CLIENT_INSTANCE_KEY = "atelier-studio.client-instance-id";
let clientInstanceId: string | null = null;

/** Identité éphémère stable de cette fenêtre, conservée pendant les reconnexions
 * mais distincte des autres fenêtres Atelier. */
export function getClientInstanceId(): string {
  if (clientInstanceId) return clientInstanceId;
  try { clientInstanceId = sessionStorage.getItem(CLIENT_INSTANCE_KEY); } catch { /* webview restreinte */ }
  if (!clientInstanceId) {
    clientInstanceId = crypto.randomUUID();
    try { sessionStorage.setItem(CLIENT_INSTANCE_KEY, clientInstanceId); } catch { /* mémoire seulement */ }
  }
  return clientInstanceId;
}

function abortError() {
  return new DOMException("connexion sidecar annulée", "AbortError");
}

export async function connectSidecar(
  onMessage: Handler,
  onReconnect?: (ws: WebSocket) => void,
  onDisconnect?: () => void,
  signal?: AbortSignal,
): Promise<WebSocket> {
  return connectSidecarAttempt(onMessage, onReconnect, onDisconnect, signal, false);
}

/** Au-delà, la tentative est abandonnée : un serveur figé accepte la connexion
 *  sans jamais l'ouvrir, et aucune autre tentative ne partait. */
const OPEN_TIMEOUT_MS = 10_000;

async function connectSidecarAttempt(
  onMessage: Handler,
  onReconnect: ((ws: WebSocket) => void) | undefined,
  onDisconnect: (() => void) | undefined,
  signal: AbortSignal | undefined,
  forceRefresh: boolean,
): Promise<WebSocket> {
  if (signal?.aborted) throw abortError();
  const { port, token } = forceRefresh
    ? await refreshSidecarInfo()
    : await ensureSidecarInfo();
  if (signal?.aborted) throw abortError();
  const q = token ? `?token=${encodeURIComponent(token)}` : "";
  const ws = new WebSocket(`ws://127.0.0.1:${port}${q}`);
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  const onAbort = () => {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    ws.onclose = null;
    try { ws.close(); } catch { /* déjà fermée */ }
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  ws.onmessage = (e) => {
    try {
      onMessage(JSON.parse(String(e.data)));
    } catch (error) {
      console.warn("sidecar: message non JSON ignoré", e.data, error);
    }
  };
  // Chaque tentative retire ses listeners du signal partagé : un sidecar qui
  // flappe empilait sinon une closure (retenant la socket morte) par
  // reconnexion, pour toute la vie de l'app.
  let openAbort: (() => void) | null = null;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise((res, rej) => {
      openAbort = () => rej(abortError());
      openTimer = setTimeout(() => rej(new Error("connexion sidecar jamais ouverte")), OPEN_TIMEOUT_MS);
      ws.onopen = res;
      ws.onerror = rej;
      signal?.addEventListener("abort", openAbort, { once: true });
    });
  } catch (error) {
    if (openAbort) signal?.removeEventListener("abort", openAbort);
    signal?.removeEventListener("abort", onAbort);
    ws.close();
    throw error;
  } finally {
    clearTimeout(openTimer);
  }
  if (openAbort) signal?.removeEventListener("abort", openAbort);
  if (signal?.aborted) throw abortError();
  ws.send(JSON.stringify({ type: "clientHello", clientInstanceId: getClientInstanceId() }));
  ws.send(JSON.stringify({ type: "listThreads" }));
  ws.send(JSON.stringify({ type: "providerStatus" }));
  // Intégrations (Ragdoc, gbrain, NAS, grappes) : tant que la réponse n'est pas
  // arrivée, lib/integrations les tient pour désactivées — rien de distant ne
  // part avant de savoir ce qui est configuré. Redemandé à chaque reconnexion.
  ws.send(JSON.stringify({ type: "integrations" }));
  // Premier lancement (lib/setupEnvironment) : agents prêts ou non, outils
  // présents ou non. Seules demandes automatiques — ensuite, uniquement sur
  // « Revérifier ». Redemandées à chaque reconnexion comme les autres.
  // `probe` : seuls Claude et Codex sont sondés ici (deux sous-commandes
  // locales rapides) ; la sonde de Kimi ouvre un serveur ACP, réservée aux
  // Réglages et à « Revérifier ».
  ws.send(JSON.stringify({ type: "setupStatus", probe: ["claude", "codex", "opencode"] }));
  ws.send(JSON.stringify({ type: "environmentStatus" }));
  markBootMetric("wsReady");
  // reconnexion auto : sidecar tué/crashé → sidecar_port respawn + nouveau WS.
  // Backoff exponentiel : marteler sidecar_port pendant qu'un spawn+health est
  // déjà en cours empile des sidecars rivaux qui s'entre-tuent via sidecar.pid.
  // Une connexion réussie installe un nouveau onclose → le délai repart à 1 s.
  // Tout est neutralisé par l'abort : onclose détaché, timers annulés.
  ws.onclose = () => {
    if (signal?.aborted) return;
    invalidateSidecarInfo();
    onDisconnect?.();
    let delay = 1000;
    const retry = () => {
      if (signal?.aborted) return;
      connectSidecarAttempt(onMessage, onReconnect, onDisconnect, signal, true)
        .then((next) => {
          // la relève est en place : le onAbort de CETTE tentative (et sa
          // socket morte) n'ont plus de raison de rester accrochés au signal
          signal?.removeEventListener("abort", onAbort);
          onReconnect?.(next);
        })
        .catch(() => {
          if (signal?.aborted) return;
          delay = Math.min(delay * 2, 30000);
          retryTimer = setTimeout(retry, delay);
        });
    };
    retryTimer = setTimeout(retry, delay);
  };
  return ws;
}

export type SendOptions = {
  threadId: string;
  projectRoot: string;
  /** Exact Markdown draft exposed by the managed free-discussion surface. */
  discussionDocument?: string;
  provider: string;
  prompt: string;
  /** La commande tapée, à la fin de `prompt`, quand il porte autre chose qu'elle. */
  typed?: string;
  /** Objectif Codex que ce message fixe : posé quand l'agent a pris le message. */
  goal?: string;
  inputs?: (
    | { type: "text"; text: string }
    | { type: "local_image"; path: string }
    | { type: "skill"; name: string; path: string }
    | { type: "mention"; name: string; path: string }
  )[];
  imagePath?: string;
  attachments?: { path?: string; imagePath?: string }[];
  model?: string;
  effort?: string;
  /** Niveau de service Codex. `true` = Fast → service_tier `priority` côté
   * provider. Absent/false : aucun niveau forcé (comportement Codex normal).
   * Indépendant du modèle et de l'effort. */
  fastMode?: boolean;
  permissionMode?: string;
  /** Mode que reprendra le plan demandé. */
  permissionModeBeforePlan?: string;
  mode?: "steer" | "queue";
  /** Quand le message a été écrit (ms) : un mode choisi depuis l'emporte. */
  writtenAt?: number;
  clientMessageId?: string;
  displayEvent?: UserDisplayEvent;
  /** Ce dont parle un message sans un mot : le titre provisoire du chat. */
  subject?: string;
  webSearch?: boolean;
  additionalDirectories?: string[];
  autoReview?: { enabled: boolean; provider: string; model: string; effort: string; trigger: string; autofix?: boolean };
  /** Nouveau fil atomiquement dérivé de cette source lors d'un changement de provider. */
  handoffFromThreadId?: string;
  /** Ce que l'utilisateur regarde dans l'atelier à l'envoi (capturé au
   * submit, ou à la mise en file) — jamais recopié dans `prompt`. */
  liveContext?: LiveContext;
};

/** `WebSocket.OPEN`, en dur. Les tests remplacent le global `WebSocket` par un
 * faux sans propriétés statiques : `WebSocket.OPEN` y vaut `undefined`, et la
 * comparaison serait TOUJOURS vraie — plus rien ne partirait. Le reste du code
 * compare déjà à 1. */
const SOCKET_OPEN = 1;

/** Envoie un prompt. Retourne `false` si la socket n'est pas ouverte.
 *
 * `ws.send()` LÈVE (InvalidStateError) tant que la socket est en CONNECTING.
 * Les appelants allument leur spinner AVANT d'envoyer : sans ce retour, une
 * exception laissait le compteur tourner sur un message jamais parti, le
 * serveur n'ayant rien reçu. C'est le « je commence un chat, ça fait rien ;
 * je recommence, ça marche » — indépendant du provider, parce que le début
 * d'un chat est justement le moment où la socket se (re)connecte. */
export function sendPrompt(ws: WebSocket, t: SendOptions): boolean {
  if (ws.readyState !== SOCKET_OPEN) return false;
  try {
    ws.send(JSON.stringify({ type: "send", ...t }));
    return true;
  } catch {
    // A socket can transition to CLOSING between the readyState check and
    // send. The caller keeps its draft/receipt pending and reconciles it on
    // the next connection instead of leaving a permanent working spinner.
    return false;
  }
}

const greetedThreads = new WeakMap<WebSocket, Set<string>>();

/** L'historique d'un fil s'arrête à ce qui est fini : ce qui s'écrit en ce
 * moment n'y est pas. Le serveur, prié de le redire, le fait sur le canal du
 * direct, où rien ne le double. Une fois par fil et par connexion : ensuite,
 * on a tout reçu. Un serveur plus ancien ne dit rien, comme avant. */
export function greetThread(ws: WebSocket | null, threadId: string): void {
  if (ws?.readyState !== SOCKET_OPEN) return;
  const greeted = greetedThreads.get(ws) ?? new Set<string>();
  if (greeted.has(threadId)) return;
  greetedThreads.set(ws, greeted.add(threadId));
  ws.send(JSON.stringify({ type: "clientHello", clientInstanceId: getClientInstanceId(), threadId }));
}

/** Reconcile a durable send receipt after reconnect without replaying the
 * provider request. Unknown ids are an explicit server answer, never an
 * instruction to resend an uncertain external effect. */
export function requestReceiptStatus(ws: WebSocket, clientMessageId: string): boolean {
  if (ws.readyState !== SOCKET_OPEN || !clientMessageId) return false;
  try {
    ws.send(JSON.stringify({ type: "receiptStatus", clientMessageId }));
    return true;
  } catch {
    return false;
  }
}

export function requestCatalog(ws: WebSocket, projectRoot: string, provider?: string | null) {
  // `provider` ajoute les commandes internes de l'agent actif, absentes du
  // disque et donc introuvables au scan.
  ws.send(JSON.stringify({ type: "listCommands", projectRoot, provider: provider ?? undefined }));
  ws.send(JSON.stringify({ type: "listFiles", projectRoot }));
  // App.requestPlugins owns the Codex catalog and correlates its replies.
  // An uncorrelated request here was ignored, yet repeated costly plugin RPCs
  // on every project/provider switch (including chats using other providers).
}

export function requestFileCatalog(ws: WebSocket, projectRoot: string) {
  ws.send(JSON.stringify({ type: "listFiles", projectRoot }));
}

export type Command = { name: string; source: string; path?: string; description?: string | null };

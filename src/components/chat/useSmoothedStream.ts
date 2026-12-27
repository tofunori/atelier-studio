// Typewriter du streaming : moteur pur de débit + hook React.
// Partagé par la réponse (turns.tsx) et la pensée (ActivityBatch.tsx).
import { createContext, use, useCallback, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { type LiveAnswer, type LivePosition, useLiveAnswer } from "../../hooks/useThreadEvents";
import { ChatPaneHidden, type StreamVisibility } from "./useStreamVisibility";
import { prefersReducedMotion } from "../../lib/motion";

/** Moteur pur du typewriter (2026-08-24) : révélation à DÉBIT CONSTANT
 * ADAPTATIF au lieu du drainage proportionnel. Le 12 %/tick accélérait
 * brutalement à chaque gros delta du CLI puis décélérait en exponentielle —
 * un rythme de pompe, chunk après chunk. Ici le débit visible suit le débit
 * d'arrivée réel (EMA ~2 s), majoré par un rattrapage borné (τ = 600 ms sur
 * le retard) pour ne jamais diverger, avec un plancher pour ne jamais geler.
 * Pur et à horloge injectée : testable sans rAF réel. */
export interface StreamPace {
  /** Caractères révélés (index dans le texte cible). */
  revealed: number;
  /** Reliquat fractionnaire de caractères entre deux ticks. */
  fractional: number;
  /** Débit d'arrivée estimé (chars/s, EMA). 0 = pas encore mesuré. */
  rate: number;
  /** Horodatage de la dernière croissance RETENUE pour la mesure (-1 = jamais). */
  lastGrowthAt: number;
  /** Longueur du texte à cette dernière croissance retenue. */
  lastLen: number;
  /** Horodatage du dernier tick de révélation. */
  lastTickAt: number;
}

/** Rattrapage : le retard se résorbe avec cette constante de temps (ms). */
const PACE_CATCHUP_MS = 600;
/** Plancher (chars/s) : la révélation ne gèle jamais. */
const PACE_FLOOR_CPS = 90;
/** Plafond de croisière (chars/s) : ~15 caractères par image à 60 Hz. */
const PACE_MAX_CPS = 900;
/** Constante de temps de l'EMA du débit d'arrivée (ms). */
const PACE_RATE_TAU_MS = 2000;
/** Deux deltas à moins de 50 ms = même rafale : mesurés ensemble au suivant. */
const PACE_COALESCE_MS = 50;
/** Reprise d'un fil en cours : au plus cette queue se rejoue au montage —
 * l'essentiel s'affiche direct, seule la fin « se tape ». Un tour FRAIS
 * (texte plus court que la borne) part donc du début : le premier delta d'un
 * provider rapide peut faire 800 caractères, affiché d'un bloc c'était le
 * début du « tout d'un coup » (2026-08-25). */
const MOUNT_TAIL_CHARS = 600;
/** Finition (fin de tour) : le reliquat se déroule à ce plancher, sans le
 * plafond de croisière — vite, mais jamais téléporté. */
const FINISH_FLOOR_CPS = 600;
const FINISH_CATCHUP_MS = 300;

/** Relais bulle → texte final. Au done, le reducer REMPLACE la bulle
 * streaming par le texte final : l'ancien composant meurt avec son compte de
 * révélation, et le texte final apparaissait entier d'un coup. La clé de
 * rangée (stable au remplacement depuis le fix du flash) porte le compte
 * d'un composant à l'autre. */
const standaloneHandoffs = new Map<string, number>();
export const StreamHandoffs = createContext(standaloneHandoffs);
const MAX_HANDOFFS = 256;

/** Cadence du typewriter : une minuterie de 40 à 64 ms, PAS requestAnimationFrame.
 * Les publications étaient déjà bornées à 25 Hz ; en rAF, la boucle tournait
 * à la fréquence de l'écran (120 Hz sur ProMotion) pour ne rien publier 4
 * frames sur 5 — et chaque frame d'animation coûte à WebKit une passe de
 * rendu entière (banc chat_stream_bench, WebKit : ~10 % d'un cœur pour une
 * boucle rAF VIDE sur cette page). Exporté pour que les tests pilotent le
 * temps sans toucher aux minuteries globales de React. */
export const STREAM_TICK_MS = 40;
// Pendant une rafale, regrouper quelques mots par rendu Markdown. Le
// moteur consomme toujours le temps réellement écoulé. Aucune attente
// supplémentaire pour le premier mot, un delta isolé ou la finition.
const BATCH_MS = 64;
const BATCH_CHARS = 20;
function nextTick(p: StreamPace, length: number, finishing: boolean): number {
  const backlog = length - p.revealed;
  if (finishing || backlog < BATCH_CHARS) return STREAM_TICK_MS;
  const speed = Math.max(p.rate, (backlog * 1000) / PACE_CATCHUP_MS);
  return Math.max(STREAM_TICK_MS, Math.min(BATCH_MS, Math.floor(BATCH_CHARS * 1000 / speed)));
}
// Garder la hauteur du fil à jour quand on en lit une autre partie.
const OUT_OF_VIEW_MS = 250;
export const streamTickTimer = {
  schedule: (tick: () => void, delay = STREAM_TICK_MS): number => window.setTimeout(tick, delay),
  cancel: (id: number): void => window.clearTimeout(id),
};
export function publishStreamHandoff(key: string, revealed: number, handoffs = standaloneHandoffs): void {
  handoffs.delete(key);
  handoffs.set(key, revealed);
  if (handoffs.size > MAX_HANDOFFS) handoffs.delete(handoffs.keys().next().value!);
}
export function takeStreamHandoff(key: string, handoffs = standaloneHandoffs): number | null {
  const value = handoffs.get(key);
  if (value == null) return null;
  handoffs.delete(key);
  return value;
}

export function newStreamPace(initialLen: number): StreamPace {
  return { revealed: initialLen, fractional: 0, rate: 0, lastGrowthAt: -1, lastLen: initialLen, lastTickAt: 0 };
}

/** Ce qu'on montre d'emblée d'un texte qu'on n'a pas vu arriver : tout, sauf la
 * queue qui « se tape » quand la bulle est celle d'une réponse. */
function shownAtOnce(text: string, working: boolean, handoffKey?: string): number {
  return working && handoffKey != null ? Math.max(0, text.length - MOUNT_TAIL_CHARS) : text.length;
}

/** Note l'arrivée de texte et met à jour l'estimation de débit. */
export function paceGrowth(p: StreamPace, len: number, now: number): void {
  if (len <= p.lastLen) {
    p.lastLen = len;
    return;
  }
  if (p.lastGrowthAt < 0) {
    p.lastGrowthAt = now;
    p.lastLen = len;
    return;
  }
  const dt = now - p.lastGrowthAt;
  // Rafale coalescée : dt quasi nul donnerait un débit instantané absurde.
  // On laisse la croissance s'accumuler ; la prochaine mesure la couvrira.
  if (dt < PACE_COALESCE_MS) return;
  const inst = ((len - p.lastLen) * 1000) / dt;
  const alpha = 1 - Math.exp(-dt / PACE_RATE_TAU_MS);
  p.rate = p.rate === 0 ? inst : p.rate + alpha * (inst - p.rate);
  p.lastGrowthAt = now;
  p.lastLen = len;
}

/** Un tick de révélation. Retourne true si `revealed` a avancé.
 * `finishing` : fin de tour — le reliquat se résorbe vite (plancher élevé,
 * pas de plafond de croisière), mais toujours mot à mot. */
export function paceStep(p: StreamPace, full: string, now: number, finishing = false): boolean {
  const dt = Math.min(Math.max(now - p.lastTickAt, 0), 250);
  p.lastTickAt = now;
  const total = full.length;
  if (p.revealed >= total) {
    p.fractional = 0;
    return false;
  }
  const backlog = total - p.revealed;
  // Les rafales ordinaires gardent leur cadence. Au-delà d'une queue
  // complète, un flux soutenu à plus de 900 caractères/s ne doit pas
  // accumuler des dizaines de secondes de retard.
  const excess = Math.max(0, backlog - MOUNT_TAIL_CHARS);
  const cps = finishing
    ? Math.max(p.rate, (backlog * 1000) / FINISH_CATCHUP_MS, FINISH_FLOOR_CPS)
    : Math.min(
        Math.max(p.rate, (backlog * 1000) / PACE_CATCHUP_MS, PACE_FLOOR_CPS),
        PACE_MAX_CPS + (excess * 1000) / PACE_CATCHUP_MS,
      );
  p.fractional += (cps * dt) / 1000;
  const step = Math.floor(p.fractional);
  if (step <= 0) return false;
  let next = Math.min(total, p.revealed + step);
  // Snap à la fin du mot en cours (plan 067) : un mot apparaît entier, son
  // fade (rehypeWordFade) joue une fois — jamais un mot tronqué qui grandit
  // sans animation. S'arrêter sur un caractère non blanc (en plein mot OU
  // juste avant lui) complète le mot. Cap +24 pour les runs sans blanc
  // (URLs, code) : la progression reste garantie.
  if (next < total && !/\s/.test(full[next] ?? " ")) {
    const cap = Math.min(total, next + 24);
    while (next < cap && !/\s/.test(full[next])) next += 1;
    if (splitsPair(full, next)) next++;
  }
  // Le blanc qui suit le mot part avec lui : un delta « mot␣ » se révélait en
  // deux pas (le mot, puis l'espace seul une frame plus tard) — deux rendus
  // Markdown par delta sur des paquets fins (banc chat_stream_bench, 2026-09-15).
  while (next < total && /\s/.test(full[next])) next += 1;
  // Le mot complété dépense aussi son avance : sans cette dette, chaque
  // frame gagnait gratuitement un mot et vidait les petits deltas trop vite.
  // Une longue indentation ou des lignes blanches défilent en un pas.
  // Leur longueur n'est pas une dette à rembourser avant le mot suivant.
  p.fractional -= Math.min(next - p.revealed, step + 25);
  p.revealed = next;
  return true;
}

function splitsPair(text: string, end: number): boolean {
  const left = text.charCodeAt(end - 1);
  const right = text.charCodeAt(end);
  return left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff;
}

// La bulle en cours a son propre observateur. Son remplaçant peut encore
// avoir du texte à révéler. Écouter la fenêtre pendant ce bref relais,
// jamais pour toutes les réponses de l'historique.
const noVisibilityChange = () => () => {};
const alwaysVisible = () => false;
const documentHidden = () => document.hidden;
function watchVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}

/** Typewriter : le CLI Claude livre le texte par morceaux à l'échelle de la
 * phrase (mesuré : ~6 text_delta pour 5 phrases, même avec
 * --include-partial-messages) — affichés bruts, ils donnent une impression de
 * sauts, pas de streaming. On découple donc le rythme réseau du rythme visuel
 * (même principe que smoothStream du Vercel AI SDK) : le texte cible
 * s'accumule, une minuterie révèle le retard au débit d'arrivée estimé
 * (voir paceStep). Fin de tour : finition progressive. Au montage, le texte déjà
 * présent s'affiche sans replay (reprise de fil). Sous
 * prefers-reduced-motion, aucun typewriter : le texte brut passe tel quel. */
function useStreamClock(
  text: string, working: boolean, handoffKey: string | undefined, visibility: StreamVisibility, live: LiveAnswer | null,
) {
  const handoffs = useContext(StreamHandoffs);
  const [published, setPublished] = useState(() => {
    // Bulle de réponse (elle seule porte une clé de relais) : queue bornée
    // (reprise) ou début (tour frais). La pensée vivante, SANS clé, garde le
    // montage sans replay — elle se démonte/remonte au passage par les outils
    // et re-taper tout le bloc à chaque fois serait pire que tout. Texte
    // final : reprendre le compte relayé par la bulle qui vient de mourir,
    // sinon tout afficher (relecture d'un vieux message).
    // Read without consuming during render: StrictMode can render twice,
    // and virtualization can remount a live row with the same identity.
    const previous = handoffKey != null ? handoffs.get(handoffKey) : undefined;
    const full = live?.read() ?? text;
    return previous != null ? Math.min(previous, full.length) : shownAtOnce(full, working, handoffKey);
  });
  // La préférence ne concerne que la frappe visible. Hors champ, regrouper
  // toujours les deltas, même si le réglage change au milieu d'un lot.
  const presentation = visibility !== "visible" ? visibility : prefersReducedMotion() ? "direct" : "paced";
  const finishing = !working && presentation === "paced" && published < text.length;
  // Seule la bulle qui reprend un relais doit suivre le panneau. Abonner
  // tous les anciens messages les réveillerait à chaque changement de vue.
  const covered = finishing && use(ChatPaneHidden);
  const hidden = useSyncExternalStore(
    finishing ? watchVisibility : noVisibilityChange,
    finishing ? documentHidden : alwaysVisible,
    alwaysVisible,
  );
  const mode = hidden || covered ? "suspended" : presentation;
  const [previousMode, setPreviousMode] = useState(mode);
  const resume = (mode === "paced" && previousMode !== "paced") || (mode === "offscreen" && previousMode === "suspended");
  const pace = useRef<StreamPace | null>(null);
  if (pace.current == null) pace.current = newStreamPace(published);
  const target = useRef("");
  const active = useRef(working);
  const frame = useRef<number | null>(null);
  const lastPublishAt = useRef<number | null>(null);
  // Un pas déjà révélé attend son échéance de publication. La minuterie
  // continue jusque-là, sans attendre le prochain delta.
  const pendingPublish = useRef(false);

  useLayoutEffect(() => () => {
    if (frame.current != null) { streamTickTimer.cancel(frame.current); frame.current = null; }
  }, [mode, handoffKey, handoffs]);

  // Les fragments alimentent directement l'horloge. Seul le préfixe publié
  // est lu par React, même quand un lot contient plusieurs arrivées.
  const receive = useCallback((full: string) => {
    const previous = target.current;
    target.current = full;
    if (mode === "direct" || mode === "suspended") return;
    const p = pace.current!;
    if (mode === "offscreen") {
      if (frame.current == null && p.revealed !== full.length) {
        frame.current = streamTickTimer.schedule(() => {
          frame.current = null;
          p.revealed = target.current.length;
          setPublished(p.revealed);
        }, OUT_OF_VIEW_MS);
      }
      return;
    }
    // Au rattrapage d'un historique, les derniers mots précèdent parfois le
    // début de la réponse. Ce texte réécrit n'est pas une arrivée à taper.
    if (working && !full.startsWith(previous)) {
      p.revealed = Math.max(p.revealed, shownAtOnce(full, working, handoffKey));
      p.lastLen = full.length;
      setPublished(p.revealed);
    }
    // Un snapshot corrigé peut raccourcir la cible entre deux publications.
    // Le moteur l'a alors déjà atteinte et n'aura aucun pas pour la publier.
    if (p.revealed >= full.length) {
      p.revealed = full.length;
      p.fractional = 0;
      setPublished(full.length);
      if (handoffKey != null) {
        if (working) publishStreamHandoff(handoffKey, full.length, handoffs);
        else handoffs.delete(handoffKey);
      }
    }
    if (working) paceGrowth(p, full.length, performance.now());
    if (frame.current != null || p.revealed >= full.length) return;
    const tick = () => {
      const time = performance.now();
      frame.current = null;
      const finishing = !active.current;
      const advanced = paceStep(p, target.current, time, finishing);
      const reached = p.revealed >= target.current.length;
      // Le moteur suit les frames ; React/Markdown publient au plus à 25 Hz —
      // cible atteinte comprise pendant le tour (une frame de retard au pire ;
      // la publier « tout de suite » doublait les rendus sur des paquets fins).
      // Le premier pas et la fin du tour passent sans attendre.
      if (advanced) pendingPublish.current = true;
      const canPublish = lastPublishAt.current == null || time - lastPublishAt.current >= STREAM_TICK_MS
        || (finishing && reached);
      if (pendingPublish.current && canPublish) {
        pendingPublish.current = false;
        lastPublishAt.current = time;
        if (handoffKey != null) publishStreamHandoff(handoffKey, p.revealed, handoffs);
        setPublished(p.revealed);
      }
      if (!reached || pendingPublish.current) {
        frame.current = streamTickTimer.schedule(tick, nextTick(p, target.current.length, finishing));
      } else if (finishing && handoffKey != null) {
        handoffs.delete(handoffKey);
      }
    };
    // Une pause réseau n'est pas du temps de frappe à rattraper d'un coup.
    p.lastTickAt = performance.now();
    frame.current = streamTickTimer.schedule(tick);
  }, [working, mode, handoffKey, handoffs]);

  useLayoutEffect(() => {
    active.current = working;
    const full = live?.read() ?? text;
    if ((mode === "offscreen" || mode === "suspended") && previousMode === "direct") {
      // Le mode direct n'a pas publié de longueur. Conserver la dernière
      // valeur affichée jusqu'au premier lot hors champ.
      const length = Math.min(target.current.length, full.length);
      pace.current!.revealed = length;
      setPublished(length);
    }
    if (mode !== "paced") {
      // Une réponse terminée hors champ se relit entière, sans relais périmé.
      if (handoffKey != null) handoffs.delete(handoffKey);
      pendingPublish.current = false;
      lastPublishAt.current = null;
    }
    if (resume) {
      // Au retour le texte reçu est déjà là avant la première peinture.
      // Seuls les nouveaux deltas se taperont.
      pace.current = newStreamPace(full.length);
      setPublished(full.length);
    }
    if (mode !== previousMode) setPreviousMode(mode);
    receive(full);
  }, [text, working, mode, previousMode, resume, handoffKey, handoffs, live, receive]);

  const immediate = mode === "direct" || resume;
  return { receive, limit: immediate ? Infinity : published };
}

function prefix(full: string, limit: number) {
  if (limit >= full.length) return full;
  // Le montage d'une longue réponse et le relais entre bulles s'expriment
  // aussi en unités UTF-16. Ne jamais montrer la moitié d'un caractère.
  return full.slice(0, splitsPair(full, limit) ? limit - 1 : limit);
}

/** Les pensées et les réponses terminées reçoivent leur texte en prop. */
export function useSmoothedStream(text: string, working: boolean, handoffKey?: string, visibility: StreamVisibility = "visible"): string {
  const { limit } = useStreamClock(text, working, handoffKey, visibility, null);
  return prefix(text, limit);
}

/** Un ajout au-delà du préfixe publié alimente le moteur sans changer
 * l'instantané de React. Une correction du préfixe reste immédiate. */
export function useSmoothedAnswer(
  threadId: string | null, text: string, working: boolean, handoffKey?: string, visibility: StreamVisibility = "visible",
  position?: LivePosition,
): string {
  const live = useLiveAnswer(threadId, text, position);
  const { receive, limit } = useStreamClock(text, working, handoffKey, visibility, live);
  const subscribe = useCallback((notify: () => void) => {
    // Le store continue à recevoir les fragments. Le rendu relira un
    // instantané complet à la reprise, y compris une correction du début.
    if (!live || visibility === "suspended") return () => {};
    return live.subscribe(full => {
      receive(full);
      notify();
    });
  }, [live, receive, visibility]);
  const snapshot = () => {
    const full = live?.read() ?? text;
    return visibility === "visible" && prefersReducedMotion() ? full : prefix(full, limit);
  };
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

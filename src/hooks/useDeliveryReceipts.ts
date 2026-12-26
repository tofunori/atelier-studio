import { useLayoutEffect, useRef, useState } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { requestReceiptStatus, sendPrompt } from "../lib/ws";
import type { AppBanner } from "../lib/appBanner";
import { MAX_RESENDS, loadOutgoingMessages, saveOutgoingMessages, type OutgoingMessage } from "../lib/outgoingMessages";
import { t } from "../lib/i18n";

export type DeliveryStatus = "unconfirmed" | "received" | "started" | "completed" | "failed" | "cancelled" | "uncertain" | "unknown";
export type DeliveryState = {
  status: DeliveryStatus;
  threadId?: string;
  provider?: string;
  issue?: string;
  updatedAt?: string;
};

function loadPendingReceiptIds() {
  if (typeof localStorage === "undefined") return new Set<string>();
  try {
    const raw = JSON.parse(localStorage.getItem("atelier-studio.pending-receipts") ?? "[]");
    return new Set<string>(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string" && id.length > 0) : []);
  } catch {
    return new Set<string>();
  }
}

const terminalDeliveryStatuses = new Set<DeliveryStatus>(["completed", "failed", "cancelled", "uncertain", "unknown"]);

/** Accusés de réception des envois : chaque envoi reste « en attente » (persisté
 *  en localStorage) jusqu'à une réponse terminale du serveur, avec au plus trois
 *  sondes `requestReceiptStatus` par connexion. Un message que le serveur dit
 *  n'avoir jamais reçu repart à l'identique, sous le même identifiant : le
 *  serveur réserve cet identifiant avant d'agir, il n'ouvre donc jamais deux
 *  tours pour un même message. Un effet incertain, lui, ne se renvoie jamais. */
export function useDeliveryReceipts(
  ws: MutableRefObject<WebSocket | null>,
  setAppBanner: Dispatch<SetStateAction<AppBanner | null>>,
  handlers: {
    /** Vrai quand la liste des conversations de cette connexion est arrivée :
     *  une conversation née hors ligne se publie avant que son message reparte. */
    canResend: () => boolean;
    deleting: (threadId: string) => boolean;
    /** Message qui n'a ouvert aucun tour et ne repartira pas tout seul. */
    onRefused: (message: OutgoingMessage, reason: string | null) => void;
    /** Message perdu avec l'ancienne connexion, reparti sur celle-ci. */
    onResent: (message: OutgoingMessage) => void;
  },
) {
  // toujours les gestionnaires du dernier rendu, même depuis une minuterie
  const handlersRef = useRef(handlers);
  useLayoutEffect(() => { handlersRef.current = handlers; });
  const [deliveryStates, setDeliveryStates] = useState<Record<string, DeliveryState>>({});
  const deliveryStatesRef = useRef(new Map<string, DeliveryState>());
  const pendingReceiptIdsRef = useRef(loadPendingReceiptIds());
  const receiptRetryAttemptsRef = useRef(new Map<string, number>());
  const receiptRetryTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const receiptRetrySocketRef = useRef<WebSocket | null>(null);
  const [outgoing] = useState(loadOutgoingMessages);
  /** Messages « inconnus » du serveur qui attendent la liste des conversations. */
  const lostRef = useRef(new Set<string>());
  /** Messages déjà rendus : un refus arrive en accusé ET en erreur, la seconde
   *  réponse n'a plus rien à dire. */
  const returnedRef = useRef(new Set<string>());
  /** Connexion sur laquelle chaque message est parti pour la dernière fois. */
  const sentOnRef = useRef(new Map<string, WebSocket>());

  function persistPendingReceiptIds() {
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.setItem("atelier-studio.pending-receipts", JSON.stringify([...pendingReceiptIdsRef.current]));
    } catch { /* a full/private storage must not block the send path */ }
  }

  function clearReceiptRetry(clientMessageId: string) {
    const timer = receiptRetryTimersRef.current.get(clientMessageId);
    if (timer != null) clearTimeout(timer);
    receiptRetryTimersRef.current.delete(clientMessageId);
    receiptRetryAttemptsRef.current.delete(clientMessageId);
  }

  function rememberDeliveryState(clientMessageId: string, state: DeliveryState) {
    deliveryStatesRef.current.set(clientMessageId, state);
    // Keep a bounded client-side view. Pending ids are retained until their
    // terminal/uncertain answer; old terminal rows are presentation history.
    if (deliveryStatesRef.current.size > 512) {
      for (const [id, old] of deliveryStatesRef.current) {
        if (terminalDeliveryStatuses.has(old.status)) {
          deliveryStatesRef.current.delete(id);
          if (deliveryStatesRef.current.size <= 384) break;
        }
      }
    }
    setDeliveryStates(Object.fromEntries(deliveryStatesRef.current));
  }

  function scheduleReceiptStatus(clientMessageId: string, sock: WebSocket, immediate = false) {
    if (!pendingReceiptIdsRef.current.has(clientMessageId)) return;
    if (receiptRetryTimersRef.current.has(clientMessageId)) return;
    const attempt = receiptRetryAttemptsRef.current.get(clientMessageId) ?? 0;
    if (attempt >= 3) return;
    const delay = immediate ? 0 : [1000, 2000, 4000][attempt] ?? 4000;
    const timer = setTimeout(() => {
      receiptRetryTimersRef.current.delete(clientMessageId);
      if (!pendingReceiptIdsRef.current.has(clientMessageId)) return;
      if (ws.current !== sock || sock.readyState !== 1) {
        if (ws.current?.readyState === 1) scheduleReceiptStatus(clientMessageId, ws.current, true);
        return;
      }
      receiptRetryAttemptsRef.current.set(clientMessageId, attempt + 1);
      if (!requestReceiptStatus(sock, clientMessageId)) return;
      // A response may arrive before this timer is installed; coalescing by id
      // makes the following bounded probe harmless and avoids a resend.
      if (attempt + 1 < 3) scheduleReceiptStatus(clientMessageId, sock);
    }, delay);
    receiptRetryTimersRef.current.set(clientMessageId, timer);
  }

  function reconcilePendingReceipts(sock: WebSocket) {
    if (receiptRetrySocketRef.current !== sock) {
      for (const clientMessageId of pendingReceiptIdsRef.current) clearReceiptRetry(clientMessageId);
      receiptRetrySocketRef.current = sock;
    }
    for (const clientMessageId of pendingReceiptIdsRef.current) {
      scheduleReceiptStatus(clientMessageId, sock, true);
    }
  }

  function trackReceipt(clientMessageId: string, message: OutgoingMessage) {
    pendingReceiptIdsRef.current.add(clientMessageId);
    persistPendingReceiptIds();
    outgoing.set(clientMessageId, { ...message, resends: 0 });
    saveOutgoingMessages(outgoing);
    if (ws.current) sentOnRef.current.set(clientMessageId, ws.current);
    rememberDeliveryState(clientMessageId, {
      status: "unconfirmed", threadId: message.threadId, provider: message.payload.provider,
    });
    if (ws.current?.readyState === 1) scheduleReceiptStatus(clientMessageId, ws.current);
  }

  /** Plus rien à renvoyer ni à rendre pour ce message : le serveur l'a pris, ou
   *  il a été rendu. */
  function settleOutgoing(clientMessageId: string) {
    lostRef.current.delete(clientMessageId);
    sentOnRef.current.delete(clientMessageId);
    if (outgoing.delete(clientMessageId)) saveOutgoingMessages(outgoing);
  }

  /** Un message de ce fil n'est pas encore pris par le serveur. `lost` : ne
   *  compte que ceux partis sur une connexion tombée depuis, dont le serveur
   *  n'a rien dit ; aucun autre message ne doit partir avant eux. */
  function awaiting(threadId: string, lost = false): boolean {
    for (const [clientMessageId, message] of outgoing) {
      if (message.threadId === threadId && (!lost || sentOnRef.current.get(clientMessageId) !== ws.current)) return true;
    }
    return false;
  }

  function settleReceipt(clientMessageId: string) {
    pendingReceiptIdsRef.current.delete(clientMessageId);
    persistPendingReceiptIds();
    clearReceiptRetry(clientMessageId);
  }

  function resend(clientMessageId: string): boolean {
    const message = outgoing.get(clientMessageId);
    if (!message || message.resends >= MAX_RESENDS || !ws.current) return false;
    // Includes delayed REQUEST_BUSY retries that outlive their original socket.
    if (handlersRef.current.deleting(message.threadId) || !handlersRef.current.canResend()) {
      lostRef.current.add(clientMessageId);
      return true;
    }
    if (!sendPrompt(ws.current, message.payload)) return false;
    message.resends += 1;
    lostRef.current.delete(clientMessageId);
    sentOnRef.current.set(clientMessageId, ws.current);
    clearReceiptRetry(clientMessageId);
    scheduleReceiptStatus(clientMessageId, ws.current);
    handlersRef.current.onResent(message);
    return true;
  }

  /** Le serveur était trop occupé pour lire le message : il repart tout seul un
   *  peu plus tard. `false` quand il a déjà été assez retenté. */
  function resendLater(clientMessageId: string): boolean {
    const message = outgoing.get(clientMessageId);
    if (!message || message.resends >= MAX_RESENDS) return false;
    setTimeout(() => {
      // socket fermée entre-temps : la reconnexion demandera où il en est
      if (outgoing.get(clientMessageId) === message) resend(clientMessageId);
    }, 1500 * (message.resends + 1));
    return true;
  }

  function refuse(clientMessageId: string, reason: string | null) {
    const message = outgoing.get(clientMessageId);
    if (!message) return;
    settleOutgoing(clientMessageId);
    settleReceipt(clientMessageId);
    returnedRef.current.add(clientMessageId);
    rememberDeliveryState(clientMessageId, {
      status: "failed", threadId: message.threadId, provider: message.payload.provider, ...(reason ? { issue: reason } : {}),
    });
    handlersRef.current.onRefused(message, reason);
  }

  /** La liste des conversations est là : ce que le serveur n'avait jamais reçu
   *  repart maintenant. */
  function resendLost() {
    for (const clientMessageId of [...lostRef.current]) {
      if (!resend(clientMessageId)) refuse(clientMessageId, null);
    }
  }

  /** Stop : plus aucun message de ce fil ne repart tout seul. Il revient au
   *  champ si le serveur répond qu'il ne l'a pas pris. */
  function stopResending(threadId: string) {
    for (const message of outgoing.values()) if (message.threadId === threadId) message.resends = MAX_RESENDS;
  }

  /** Conversation supprimée : ses messages n'ont plus de destination. */
  function forgetOutgoing(threadId: string) {
    for (const [clientMessageId, message] of [...outgoing]) {
      if (message.threadId !== threadId) continue;
      settleOutgoing(clientMessageId);
      settleReceipt(clientMessageId);
    }
  }

  /** Erreur du serveur en réponse à un envoi. `true` = prise en charge ici ;
   *  `false` = envoi qu'on ne suit pas, l'appelant montre l'erreur. */
  function handleSendError(msg: any): boolean {
    const clientMessageId = typeof msg.clientMessageId === "string" ? msg.clientMessageId : "";
    if (!outgoing.has(clientMessageId)) return returnedRef.current.has(clientMessageId);
    if (msg.code === "REQUEST_BUSY" && resendLater(clientMessageId)) return true;
    // Identifiant déjà réservé : le serveur a bien ce message, sous une autre forme.
    if (msg.code === "SEND_ID_COLLISION") {
      const { threadId, payload } = outgoing.get(clientMessageId)!;
      settleOutgoing(clientMessageId);
      settleReceipt(clientMessageId);
      rememberDeliveryState(clientMessageId, { status: "received", threadId, provider: payload.provider });
      return true;
    }
    refuse(clientMessageId, typeof msg.message === "string" && msg.message ? msg.message : null);
    return true;
  }

  function handleSendReceipt(msg: any) {
    const clientMessageId = typeof msg.clientMessageId === "string" ? msg.clientMessageId : "";
    if (!clientMessageId || returnedRef.current.has(clientMessageId)) return;
    const status = (typeof msg.status === "string" ? msg.status : "unknown") as DeliveryStatus;
    // Réponse directe et annonce se croisent : un envoi fini ne redevient pas « reçu ».
    const known = deliveryStatesRef.current.get(clientMessageId)?.status ?? "unknown";
    if (["received", "started"].includes(status) && ["completed", "failed", "cancelled"].includes(known)) return;
    // Un tour s'est ouvert : son échec ou son arrêt se lit dans la conversation.
    const opened = typeof msg.turnId === "string" && msg.turnId.length > 0;
    if (outgoing.has(clientMessageId)) {
      if (status === "unknown") {
        if (!handlersRef.current.canResend()) lostRef.current.add(clientMessageId);
        else if (!resend(clientMessageId)) refuse(clientMessageId, null);
        return;
      }
      if (!opened && (status === "failed" || status === "cancelled")) {
        refuse(clientMessageId, typeof msg.issue === "string" && msg.issue ? msg.issue : null);
        return;
      }
      // « Reçu » ne veut pas encore dire « pris » : l'envoi peut être refusé
      // pendant sa préparation. Il ne repart plus, mais il peut encore être rendu.
      if (status === "received") {
        outgoing.get(clientMessageId)!.resends = MAX_RESENDS;
        if (ws.current) sentOnRef.current.set(clientMessageId, ws.current);
      } else settleOutgoing(clientMessageId);
    }
    const state: DeliveryState = {
      status,
      ...(typeof msg.threadId === "string" ? { threadId: msg.threadId } : {}),
      ...(typeof msg.provider === "string" ? { provider: msg.provider } : {}),
      ...(typeof msg.issue === "string" ? { issue: msg.issue } : {}),
      ...(typeof msg.updatedAt === "string" ? { updatedAt: msg.updatedAt } : {}),
    };
    rememberDeliveryState(clientMessageId, state);
    if (terminalDeliveryStatuses.has(status)) {
      settleReceipt(clientMessageId);
    } else if ((receiptRetryAttemptsRef.current.get(clientMessageId) ?? 0) > 0 && ws.current?.readyState === 1) {
      scheduleReceiptStatus(clientMessageId, ws.current);
    }
    if (status === "uncertain") {
      setAppBanner({
        requestType: "sendReceipt",
        clientMessageId,
        threadId: state.threadId,
        uncertain: true,
        title: t("notice.to-check"),
        text: t("notice.uncertain"),
        actionLabel: t("notice.check"),
        onAction: () => { if (ws.current?.readyState === 1) requestReceiptStatus(ws.current, clientMessageId); },
        closable: true,
      });
    } else if ((status === "failed" && !opened) || status === "unknown") {
      setAppBanner({
        requestType: "sendReceipt",
        clientMessageId,
        threadId: state.threadId,
        title: t(status === "unknown" ? "notice.to-check" : "delivery.failed"),
        text: status === "unknown" ? t("notice.lost") : state.issue || t("notice.no-reason"),
        closable: true,
      });
    } else {
      setAppBanner((banner) => banner?.requestType === "sendReceipt" && banner.clientMessageId === clientMessageId ? null : banner);
    }
  }

  return {
    deliveryStates, trackReceipt, handleSendReceipt, handleSendError, reconcilePendingReceipts,
    /** Le message est écrit dans la conversation : il n'y a plus rien à rendre. */
    confirmTaken: settleOutgoing,
    resendLost, stopResending, forgetOutgoing, awaiting,
  };
}

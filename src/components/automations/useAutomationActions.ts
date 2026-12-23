// Ce qu'on demande au serveur pour une automatisation, et ce qu'il en a fait.
// Il répond par la liste entière : une demande a réussi quand la liste le montre.
import { useEffect, useRef, useState } from "react";
import type { Automation } from "../../lib/automations";
import { t } from "../../lib/i18n";
import { showError, showSuccess } from "../ui/toast";
import { automationText } from "./automationText";

type Request = {
  message: { type: string; [key: string]: unknown };
  /** la liste reçue montre-t-elle le résultat ? absent : une réponse à part le dit */
  done?: (list: Automation[]) => boolean;
  onDone?: () => void;
};

export function useAutomationActions(ws: WebSocket | null, automations: Automation[] | null) {
  const [request, setRequest] = useState<Request | null>(null);
  const current = useRef<Request | null>(null);

  function settle(next: Request | null) {
    current.current = next;
    setRequest(next);
  }

  useEffect(() => {
    const asked = current.current;
    if (!asked?.done || !automations || !asked.done(automations)) return;
    settle(null);
    asked.onDone?.();
  }, [automations]);

  useEffect(() => {
    if (!ws) return;
    const onMessage = (event: MessageEvent) => {
      if (!current.current) return;
      let message: { type?: string; requestType?: string; message?: unknown };
      try { message = JSON.parse(String(event.data)); } catch { return; }
      if (message.type === "automationRunStarted") {
        settle(null);
        void showSuccess(automationText().started);
      }
      // une erreur qui nomme une autre demande n'est pas la nôtre
      if (message.type === "error" && !message.requestType) {
        settle(null);
        void showError(String(message.message ?? automationText().failed));
      }
    };
    ws.addEventListener("message", onMessage);
    return () => ws.removeEventListener("message", onMessage);
  }, [ws]);

  function send(next: Request) {
    if (ws?.readyState !== WebSocket.OPEN) { void showError(t("app.sidecar-disconnected")); return; }
    settle(next);
    ws.send(JSON.stringify(next.message));
  }

  return {
    busy: request != null,
    save(automation: Partial<Automation>, onDone?: () => void) {
      const known = new Map(automations?.map((item) => [item.id, item.updatedAt]));
      send({
        message: { type: automation.id ? "updateAutomation" : "createAutomation", automation },
        done: (list) => list.some((item) => (automation.id
          ? item.id === automation.id && item.updatedAt !== known.get(item.id)
          : !known.has(item.id))),
        onDone,
      });
    },
    remove: (id: string) => send({
      message: { type: "deleteAutomation", id },
      done: (list) => !list.some((item) => item.id === id),
    }),
    run: (id: string) => send({ message: { type: "runAutomationNow", id } }),
  };
}

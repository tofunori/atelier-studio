// Un lecteur seul connaît ses annotations, son historique local et sa page.
// Il peut refuser la mise en veille sans que l'hôte essaie de les deviner.
const QUIET = 60_000;
const RECENT = 5 * 60_000;

/** Une réponse par demande, sur un port privé. Fermer l'onglet, changer de
 *  cible ou le réactiver annule aussi une réponse déjà en route. */
export function scheduleReaderSleep(
  frame: HTMLIFrameElement,
  url: string,
  recent: () => boolean,
  suspend: (resumeUrl: string) => void,
) {
  let port: MessagePort | undefined;
  let cancelled = false;
  const address = new URL(url);
  const source = frame.src;
  const hidden = () => !cancelled && frame.isConnected && frame.src === source
    && !!frame.closest("[hidden]") && !frame.getClientRects().length;
  const ask = () => {
    if (!hidden() || !frame.contentWindow || typeof MessageChannel !== "function") return;
    const { port1, port2 } = new MessageChannel();
    port = port1;
    port1.onmessage = ({ data }) => {
      const allowed = hidden();
      cancel();
      if (!allowed || typeof data !== "string" || !data.length || data.length > 256) return;
      // Le repère est opaque pour l'hôte. Il reste dans le fragment local,
      // avec le jeton d'origine, et ne passe jamais dans les requêtes HTTP.
      address.hash += (address.hash ? "&" : "") + "atelier_pdf_place=" + encodeURIComponent(data);
      suspend(address.toString());
    };
    const nonce = new URLSearchParams(address.hash.slice(1)).get("atelier_nonce");
    timer = window.setTimeout(cancel, 5_000);
    try {
      frame.contentWindow.postMessage({ type: "atelier-pdf-sleep", nonce }, address.origin, [port2]);
    } catch {
      // Un WebKit qui refuse le transfert de port garde le lecteur monté.
      cancel();
      port2.close?.();
    }
  };
  let timer = window.setTimeout(() => {
    if (recent()) timer = window.setTimeout(ask, RECENT - QUIET);
    else ask();
  }, QUIET);
  function cancel() {
    if (cancelled) return;
    cancelled = true;
    window.clearTimeout(timer);
    port?.close();
  }
  return cancel;
}

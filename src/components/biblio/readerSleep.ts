// Un lecteur seul connaît ses annotations, son historique local et sa page.
// Il peut refuser la mise en veille sans que l'hôte essaie de les deviner.
const QUIET = 60_000;
const RECENT = 5 * 60_000;
const MIN_IDLE = 6_000;
const KEEP_WARM = 4;

/** Un groupe par bibliothèque, dans l'ordre des visites. Au cinquième
 * lecteur, les plus anciens peuvent se libérer après six secondes de
 * repos. Revérifier aussi à l'arrivée d'un lecteur : l'attente peut être
 * terminée depuis longtemps. Ni scrutation ni éviction forcée. */
export function createReaderPool() {
  const readers = new Map<HTMLIFrameElement, (() => void) | null>();
  const trim = () => {
    let extra = readers.size - KEEP_WARM;
    for (const request of readers.values()) {
      if (extra-- <= 0) break;
      request?.();
    }
  };
  return (frame: HTMLIFrameElement, active: boolean, url: string, suspend: (url: string) => void) => {
    readers.set(frame, null);
    const recent = () => Array.from(readers.keys()).slice(-2).includes(frame);
    const cancel = active ? undefined : scheduleReaderSleep(frame, url, recent, suspend, ask => {
      readers.set(frame, ask);
      trim();
    });
    trim();
    return () => {
      readers.delete(frame);
      cancel?.();
    };
  };
}

/** Une réponse par demande, sur un port privé. Fermer l'onglet, changer de
 *  cible ou le réactiver annule aussi une réponse déjà en route. */
export function scheduleReaderSleep(
  frame: HTMLIFrameElement,
  url: string,
  recent: () => boolean,
  suspend: (resumeUrl: string) => void,
  ready?: (ask: () => void) => void,
) {
  let port: MessagePort | undefined;
  let cancelled = false;
  const address = new URL(url);
  const source = frame.src;
  const hidden = () => !cancelled && frame.isConnected && frame.src === source
    && !!frame.closest("[hidden]") && !frame.getClientRects().length;
  const ask = () => {
    if (port || !hidden() || !frame.contentWindow || typeof MessageChannel !== "function") return;
    window.clearTimeout(timer);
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
  const afterQuiet = () => {
    if (recent()) timer = window.setTimeout(ask, RECENT - QUIET);
    else ask();
  };
  let timer = window.setTimeout(() => {
    timer = window.setTimeout(afterQuiet, QUIET - MIN_IDLE);
    ready?.(ask);
  }, MIN_IDLE);
  function cancel() {
    if (cancelled) return;
    cancelled = true;
    window.clearTimeout(timer);
    port?.close();
  }
  return cancel;
}

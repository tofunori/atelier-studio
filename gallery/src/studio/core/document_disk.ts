import type {DocumentSessionOptions, DocumentWriteResult} from "./document_session";

interface Reply {text?: unknown; mtime?: unknown; revision?: string; error?: string; ok?: boolean}

/** Le fichier d'un éditeur, par le serveur de la galerie.
 *
 * Chaque demande a une limite de temps : sans elle, une sonde restée sans
 * réponse rendrait l'éditeur aveugle aux écritures de l'agent, et un ⌘S perdu
 * ferait attendre tous les suivants. */
export function createDocumentDisk(
  path: string,
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>,
): Pick<DocumentSessionOptions, "read" | "stat" | "write"> {
  const at = (route: string): string => `/${route}?path=${encodeURIComponent(path)}`;
  const ask = async (url: string, seconds: number, init?: RequestInit): Promise<{status: number; reply: Reply}> => {
    // `AbortSignal.timeout` manque au WebKit de macOS 12.
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), seconds * 1000);
    try {
      const response = await fetchImpl(url, {...init, signal: stop.signal});
      const status = response.status;
      if (status === 413) return {status, reply: {error: "Document trop volumineux pour le serveur (HTTP 413). Ton texte reste dans l’éditeur."}};
      const reply: Reply | null = await response.json().catch(() => null);
      if (!reply || typeof reply !== "object" || ((status >= 400 || reply.ok === false) && !reply.error)) {
        return {status, reply: {error: `Réponse invalide (HTTP ${status})`}};
      }
      return {status, reply};
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    async read() {
      const {status, reply} = await ask(at("code"), 30).catch(() => { throw new Error("le serveur de l'app ne répond pas"); });
      if (reply.error || typeof reply.text !== "string") throw new Error(reply.error || `HTTP ${status}`);
      return {text: reply.text, mtime: Number(reply.mtime),
        ...(typeof reply.revision === "string" ? {revision: reply.revision} : {})};
    },
    async stat() {
      const mtime = Number((await ask(at("statfile"), 10)).reply.mtime);
      return Number.isFinite(mtime) ? mtime : null;
    },
    async write(text, mtime, revision) {
      const {reply} = await ask("/codesave", 60, {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({path, text, mtime, revision}),
      }).catch(() => { throw new Error("non enregistré : le serveur de l'app ne répond pas. Ton texte reste ici, enregistre de nouveau"); });
      return reply as DocumentWriteResult;
    },
  };
}

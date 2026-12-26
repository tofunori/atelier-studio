import type {DocumentSessionOptions, DocumentWriteResult} from "./document_session";

interface Reply {
  text?: unknown; mtime?: unknown; revision?: string; error?: string; ok?: boolean;
  maxHistoryBytes?: number; maxDraftBytes?: number; maxSaveBytes?: number;
}

/** Les limites viennent de la galerie. On vérifie le texte à sa lecture,
 *  jamais à la frappe. Les documents courts ne sont pas réencodés. */
function sizeWarning(path: string, text: string, reply: Reply): string {
  const history = reply.maxHistoryBytes ?? Infinity;
  const draft = (reply.maxDraftBytes ?? Infinity) / 2;
  const save = reply.maxSaveBytes ?? Infinity;
  // Au plus trois octets UTF-8 par unité UTF-16 et six si JSON l’échappe.
  const checkSave = 6 * (text.length + path.length + (reply.revision?.length ?? 0)) + 128 > save;
  if (!checkSave && text.length * 3 <= Math.min(history, draft)) return "";
  const utf8 = new TextEncoder();
  const bytes = text.length > Math.max(history, draft, save) ? text.length : utf8.encode(text).byteLength;
  const extra = bytes > history ? " L’historique des versions est aussi indisponible." : "";
  if (bytes > save || (checkSave && utf8.encode(JSON.stringify({path, text, mtime: reply.mtime, revision: reply.revision})).byteLength > save)) {
    return `Fichier trop volumineux pour être enregistré ici.${extra} Faites une copie et scindez-le avant toute modification.`;
  }
  if (bytes > draft) return `Fichier trop volumineux pour un brouillon de secours.${extra} Faites une copie avant toute modification.`;
  if (bytes > history) return "Fichier trop volumineux pour l’historique des versions. Faites une copie avant toute modification.";
  return "";
}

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
      if (status === 422 && /UTF-?8/i.test(reply.error ?? "")) {
        const kept = init?.method === "POST" ? " Tes retouches restent dans l’éditeur." : "";
        return {status, reply: {error: `Fichier non UTF-8. L’original reste intact.${kept} Duplique le fichier, puis enregistre la copie en UTF-8 dans un éditeur qui reconnaît son encodage.`}};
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
      const warning = sizeWarning(path, reply.text, reply);
      return {text: reply.text, mtime: Number(reply.mtime),
        ...(warning ? {sizeWarning: warning} : {}),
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

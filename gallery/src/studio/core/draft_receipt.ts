import type {DocumentDraft} from "./document_session";

/** Un rechargement peut lire le brouillon avant que le POST de pagehide
 * n'arrive au serveur. Seul le reçu attendu voyage avec la vue, sans
 * conserver une seconde copie du texte ni de sa base dans le navigateur. */
const KEY = "atelier.draft.receipts.v1";
const LIFETIME = 30_000;
const LIMIT = 8;
const RETRY_MS = [40, 100, 260, 600];

interface Receipt {
  path: string;
  order: string;
  time: number;
}

function receipts(raw: string | null, now: number): Receipt[] {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data.slice(-LIMIT).filter(r =>
      typeof r?.path === "string" && typeof r.order === "string" && /^[\da-f-]{36}\/\d{1,16}$/i.test(r.order)
      && Number.isFinite(r.time) && r.time <= now && r.time > now - LIFETIME) : [];
  } catch { return []; }
}

/** Mémoriser à la sortie ou consommer une seule fois à la réouverture.
 * Un stockage indisponible (WKWebView) n'empêche jamais le POST ni le GET. */
export function exitReceipt(win: Window, path: string, write?: {editor: string; sequence: number}): string | undefined {
  try {
    const storage = win.sessionStorage;
    const now = Date.now();
    const raw = storage.getItem(KEY);
    if (!raw && !write) return;
    const recent = receipts(raw, now);
    const pending = recent.find(r => r.path === path);
    const rest = recent.filter(r => r.path !== path);
    if (write) rest.push({path, order: `${write.editor}/${write.sequence}`, time: now});
    if (rest.length) storage.setItem(KEY, JSON.stringify(rest.slice(-LIMIT)));
    else storage.removeItem(KEY);
    return pending?.order;
  } catch { return undefined; }
}

type DraftRead = {error: number} | {revision: string; draft: DocumentDraft | null; unconfirmed: boolean};

export async function readDraft(
  win: Window, path: string, fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  stillCurrent: () => boolean,
): Promise<DraftRead | undefined> {
  const expected = exitReceipt(win, path);
  const url = `/draft?path=${encodeURIComponent(path)}`;
  for (let attempt = 0; stillCurrent(); attempt++) {
    const response = await fetchImpl(url, expected
      ? {cache: "no-store", headers: {"X-Atelier-Draft-Write": expected}} : undefined);
    if (!response.ok) return {error: response.status};
    const result = await response.json();
    if (result?.ok !== true || typeof result.revision !== "string"
      || (result.revision === "" ? result.draft !== null : typeof result.draft?.text !== "string")) {
      throw new Error("Invalid draft");
    }
    if (!stillCurrent()) return;
    // Une seule lecture en temps normal, y compris avec un ancien serveur.
    // Temporiser au plus une seconde si et seulement si le reçu manque.
    const unconfirmed = !!expected && result.writeMatched === false;
    const delay = RETRY_MS[attempt];
    if (!unconfirmed || delay === undefined) return {revision: result.revision, draft: result.draft, unconfirmed};
    await new Promise<void>(resolve => win.setTimeout(resolve, delay));
  }
}

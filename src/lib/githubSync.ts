// Un projet qui vit sur GitHub : ce qu'il a reçu, ce qui reste à envoyer.
// Le serveur Rust fait le travail (atelier-workspace/src/git_sync.rs) ; ici, on
// demande au bon moment et on garde la dernière réponse par projet.
// Chargé à la demande : seul un projet ouvert en a besoin.
import { wsSend } from "./wsBus";

export type SyncFile = { path: string; status: string; originalPath?: string; add?: number; del?: number };
export type SyncBlocked = "local" | "diverged" | "working" | "merging" | "detached" | "conflict";
export type GitHubError = { code: string; detail?: string };
export type SyncState = {
  /** « propriétaire/nom » ; absent si le projet ne vient pas de GitHub */
  github: string | null;
  branch: string | null;
  ahead: number;
  behind: number;
  unsent: boolean;
  files: SyncFile[];
  total: number;
  skipped: { path: string; reason: "large" | "repo" }[];
  received: { commits: number; at: number } | null;
  checkedAt: number | null;
  blocked: SyncBlocked | null;
  conflicts: string[];
  sent: boolean;
  error: GitHubError | null;
};
export type SyncAction = "look" | "check" | "receive" | "send";
export type SyncEntry = { state: SyncState | null; busy: Exclude<SyncAction, "look"> | null };

const NOTHING: SyncEntry = { state: null, busy: null };
/** Revenir sur un projet quitté il y a un instant ne redemande rien à GitHub. */
const RECEIVE_EVERY = 5 * 60_000;
/** Une fenêtre qui revient au premier plan va voir, sans rien changer. */
const CHECK_EVERY = 10 * 60_000;
const LOOK_EVERY = 3_000;

const entries = new Map<string, SyncEntry>();
const asked = new Map<string, number>();
const looked = new Map<string, number>();
const listeners = new Set<() => void>();
let shown: string | null = null;

const PREFERENCE = "atelier-studio.githubReceive";
/** Réglages › Général › GitHub : recevoir à l'ouverture, oui par défaut. */
export const receivesOnOpen = () => localStorage.getItem(PREFERENCE) !== "off";
export function setReceivesOnOpen(on: boolean) {
  if (on) localStorage.removeItem(PREFERENCE);
  else localStorage.setItem(PREFERENCE, "off");
}

export function subscribeSync(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const readSync = (root: string | null): SyncEntry => (root ? entries.get(root) ?? NOTHING : NOTHING);

function put(root: string, next: SyncEntry) {
  entries.set(root, next);
  listeners.forEach((listener) => listener());
}

function ask(root: string, action: SyncAction, more: object = {}): boolean {
  const before = readSync(root);
  // Le serveur les prend l'un après l'autre : un seul suffit, sauf à passer
  // devant une simple vérification.
  if (action !== "look" && before.busy && before.busy !== "check") return false;
  if (!wsSend({ type: "gitSync", projectRoot: root, action, ...more })) return false;
  const now = Date.now();
  looked.set(root, now);
  if (action !== "look") {
    asked.set(root, now);
    put(root, { ...before, busy: action });
  }
  return true;
}

export const lookSync = (root: string) => ask(root, "look");
export const checkSync = (root: string) => ask(root, "check");
export const receiveSync = (root: string) => ask(root, "receive", { asked: true });
export const sendSync = (root: string, message: string) => ask(root, "send", { message });

const since = (times: Map<string, number>, root: string) => Date.now() - (times.get(root) ?? 0);

/** Le projet vient d'être ouvert, ou la liaison avec le serveur est revenue :
 *  une demande restée sans réponse n'en aura plus. */
export function projectShown(root: string | null) {
  shown = root;
  if (!root) return;
  const { state, busy } = readSync(root);
  if (busy) put(root, { state, busy: null });
  if (receivesOnOpen() && since(asked, root) > RECEIVE_EVERY) ask(root, "receive");
  else ask(root, "look");
}

/** Regarder ne dit pas pourquoi le dernier échange s'est arrêté : cela reste
 *  vrai tant que les deux côtés n'ont pas bougé. */
function remember(before: SyncState | null, now: SyncState, action: SyncAction): SyncState {
  if (!before || (action !== "look" && action !== "check")) return now;
  if (now.blocked || now.error || now.branch !== before.branch || now.ahead !== before.ahead || now.behind !== before.behind) return now;
  const { blocked, conflicts } = before;
  if (blocked === "conflict") return { ...now, blocked, conflicts };
  if (now.total !== before.total) return now;
  // une vérification qui passe répond d'elle-même à une panne
  const error = action === "look" ? before.error : null;
  return blocked === "local" || blocked === "diverged" ? { ...now, blocked, conflicts, error } : { ...now, error };
}

window.addEventListener("git-sync", (event) => {
  const { projectRoot, action, state } = (event as CustomEvent).detail ?? {};
  if (typeof projectRoot !== "string") return;
  const before = readSync(projectRoot);
  // Un coup d'œil demandé avant la fin d'un envoi n'en est pas la réponse.
  // Sans état, le serveur a refusé la demande : on garde ce qu'on savait.
  put(projectRoot, { state: state ? remember(before.state, state, action) : before.state, busy: before.busy === action ? null : before.busy });
});

window.addEventListener("git-changed", (event) => {
  const root = (event as CustomEvent).detail?.projectRoot;
  if (root && root !== shown) return;
  if (shown && readSync(shown).state?.github && !readSync(shown).busy) ask(shown, "look");
});

window.addEventListener("focus", () => {
  if (!shown || !readSync(shown).state?.github) return;
  if (since(asked, shown) > CHECK_EVERY) ask(shown, "check");
  else if (since(looked, shown) > LOOK_EVERY) ask(shown, "look");
});

/** Pour les essais. */
export function resetSync() {
  entries.clear();
  asked.clear();
  looked.clear();
  shown = null;
}

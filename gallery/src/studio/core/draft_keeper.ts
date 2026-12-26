import type {DocumentDraft, DraftOutcome} from "./document_session";

/** Brouillon de secours d'un éditeur (LaTeX, Markdown, code).
 *
 * Le tampon non enregistré vit dans l'iframe : la démonter (onglet fermé,
 * changement de projet, vue chat seule, sortie de l'app, relance) le
 * détruisait sans avertir (audit du 2026-10-18, problème 1). Le gardien :
 * - écrit le tampon modifié sur le serveur galerie (`POST /draft`) au plus
 *   une fois par `delayMs` pendant la frappe, puis tente une dernière
 *   écriture au `pagehide` ;
 * - l'efface dès que le tampon redevient propre (enregistré, rechargé) ;
 * - publie l'état « modifié » à l'app hôte (`atelier-dirty`), qui demande
 *   confirmation avant de fermer l'onglet ou de quitter ;
 * - obéit à `atelier-discard-draft` (« Fermer sans enregistrer ») et répond
 *   `atelier-draft-discarded` ; à `atelier-flush-draft` (rechargement de
 *   l'iframe, sortie de l'app) et répond `atelier-draft-flushed` ; à
 *   `atelier-save-document` (« Enregistrer », à la fermeture) et répond
 *   `atelier-document-saved`, avec `ok: false` si quoi que ce soit reste à
 *   enregistrer : l'app garde alors l'onglet.
 *
 * Le brouillon vit côté serveur : le localStorage de la WebView ne survit pas
 * au redémarrage de l'app (docs/PIEGES_CONNUS.md §1). Il n'est JAMAIS écrit
 * dans le fichier : à la réouverture, il revient comme tampon modifié. */
export interface DraftKeeperOptions {
  path: string | null;
  getText(): string;
  /** Version disque sur laquelle le tampon est tapé. */
  getBase(): {text: string | null; mtime: number; revision?: string};
  onFailure?(message: string): void;
  isDirty(): boolean;
  /** Le ⌘S de l'éditeur ; faux si le fichier n'a pas été écrit. */
  save?(): Promise<boolean>;
  /** Dernière écriture du fichier en cours ou en file, sinon null. */
  pendingWrite?(): Promise<unknown> | null;
  postToHost?(payload: Record<string, unknown>): void;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  window?: Window;
  delayMs?: number;
}

export interface DraftRestoreResult {
  outcome: DraftOutcome;
  /** Secondes depuis l'époque Unix (heure d'écriture du brouillon). */
  savedAt: number | null;
}

interface DraftReply {
  ok: boolean;
  status?: number;
  revision?: string;
}

export interface DraftKeeper {
  /** Le tampon vient de changer : brouillon écrit au plus tard dans `delayMs`. */
  noteChange(): void;
  /** Même tampon modifié, mais sur une nouvelle base disque. */
  baseChanged(): void;
  /** Transition modifié ↔ enregistré : publiée à l'hôte, brouillon effacé au retour au propre. */
  setDirty(dirty: boolean): void;
  /** Relit le brouillon du serveur et le confie à `adopt` (la session). */
  restore(adopt: (draft: DocumentDraft | null) => DraftOutcome | "deferred"): Promise<DraftRestoreResult>;
  /** Écrit tout de suite (sortie de page). */
  flush(): Promise<DraftReply>;
  /** Abandon assumé : efface le brouillon et n'en écrit plus. */
  discard(): Promise<DraftReply>;
  /** Republie l'état courant à l'hôte. */
  announce(): void;
}

/** Marge sous le quota keepalive de 64 Kio, mesuré sur le corps UTF-8. */
const KEEPALIVE_LIMIT = 60_000;

export function formatDraftTime(savedAt: number | null, locale = "fr-CA"): string {
  if (!savedAt || !Number.isFinite(savedAt)) return "";
  try {
    return new Date(savedAt * 1000).toLocaleString(locale, {day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit"});
  } catch {
    return "";
  }
}

export function createDraftKeeper(options: DraftKeeperOptions): DraftKeeper {
  const win = options.window || window;
  const fetchImpl = options.fetchImpl || ((input: string, init?: RequestInit) => win.fetch(input, init));
  const delayMs = options.delayMs ?? 1000;
  const path = options.path;
  let timer: number | null = null;
  // Un brouillon peut exister côté serveur (écrit ici ou restauré) : à effacer
  // quand le tampon redevient propre.
  let mayExist = false;
  let discarded = false;
  let lastPublished: boolean | null = null;
  // Les écritures et effacements partent dans l'ordre : un effacement ne doit
  // jamais doubler une écriture encore en vol.
  let queue: Promise<DraftReply> = Promise.resolve({ok: true});
  // La chaîne vide autorise uniquement la création. Chaque écriture suivante
  // dépend de la dernière version lue ou effectivement confirmée par le serveur.
  let revision = "";
  // Une référence vers la base déjà détenue par la session, uniquement si
  // le serveur a confirmé qu'il sait la réutiliser dans cette révision.
  let confirmedBase: ReturnType<DraftKeeperOptions["getBase"]> | null = null;
  // Le POST de pagehide peut dépasser la file ou partir juste après une
  // écriture dont la réponse s'est perdue. L'ordre n'est valable que pour
  // cette instance, jamais pour un autre onglet qui relit le même document.
  const editor = win.crypto?.randomUUID?.();
  // Un effacement peut lui aussi avoir atteint le disque avant sa réponse.
  // Une nouvelle frappe peut alors recréer un brouillon absent.
  let clearing = false;
  let change = 0;
  let confirmed = -1;
  // Après un accusé, l'hôte peut encore attendre d'autres éditeurs.
  // Une seule notification suffit à invalider la confirmation de ce tampon.
  let watched = false;

  const report = (status?: number): DraftReply => {
    const message = status === 413 ? "Brouillon trop volumineux (HTTP 413). Enregistre le fichier avant de fermer."
      : status === 409 && !options.isDirty() ? "Brouillon en conflit avec une autre version. Le fichier reste inchangé."
      : status === 409 ? "Brouillon en conflit avec une autre version. Enregistre le fichier avant de fermer."
      : "Brouillon non confirmé. Enregistre le fichier avant de fermer.";
    try { options.onFailure?.(message); } catch { /* l’accusé négatif doit partir malgré tout */ }
    return {ok: false, status};
  };

  const snapshot = () => {
    const base = options.getBase(), text = options.getText();
    // Annulation pendant l’écriture du fichier. Après une interruption avant
    // l’accusé, une fusion avec l’ancienne base identique au texte conclurait
    // à tort que le tampon n’a pas changé. Garder la révision pour le conflit.
    const reverting = options.pendingWrite?.() && text === base.text;
    // Numéroter les modifications, pas les tentatives. Si pagehide renvoie
    // le même état, sa révision doit rester celle que la page suivante
    // vient de lire. Un nouveau numéro invaliderait cette reprise.
    const write = editor ? {editor, sequence: change + 1} : undefined;
    return {path, text, write, afterClear: clearing || undefined, base: reverting ? null : base.text,
      baseMtime: base.mtime, baseRevision: base.revision, revision};
  };

  async function send(clear: boolean): Promise<DraftReply> {
    if (!path) return {ok: false};
    if (!clear && (discarded || !options.isDirty())) return {ok: !options.isDirty()};
    const sent = change;
    const stop = typeof AbortController === "undefined" ? null : new AbortController();
    const timer = stop && win.setTimeout(() => stop.abort(), 10_000);
    try {
      if (clear) clearing = true;
      else mayExist = true;
      const draft = clear ? null : snapshot();
      const reuse = draft && draft.revision && !draft.afterClear && draft.base !== null
        && draft.base === confirmedBase?.text && draft.baseRevision === confirmedBase.revision
        && draft.baseMtime === confirmedBase.mtime;
      const post = (body: unknown) => fetchImpl("/draft", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify(body),
        signal: stop?.signal,
      });
      let response = await post(reuse ? {...draft, base: {fromDraft: draft.revision}}
        : draft ?? {path, clear: true, revision});
      if (reuse && (response.status === 412 || response.status === 422)) {
        // Reçu perdu ou retour à un ancien serveur. Renvoyer exactement le
        // même état avec sa base. Un vrai conflit 409 reste un refus.
        confirmedBase = null;
        response = await post(draft);
      }
      if (!response.ok) {
        if (clear) clearing = false;
        // Une révision périmée n'autorise pas l'effacement du brouillon d'autrui
        // après l'enregistrement du fichier dans cette vue.
        if (response.status === 409) mayExist = false;
        return report(response.status);
      }
      const result = await response.json();
      if (result?.ok !== true || typeof result.revision !== "string" || (result.revision === "") !== clear) return report();
      revision = result.revision;
      confirmedBase = result.reuseBase === true && draft?.base && draft.base.length >= 16_384
        && options.getBase().text === draft.base
        ? {text: draft.base, mtime: draft.baseMtime, revision: draft.baseRevision}
        : null;
      clearing = false;
      mayExist = !clear;
      confirmed = clear ? -1 : sent;
      // L'utilisateur peut continuer de taper pendant le trajet. Cet accusé
      // prouve alors l'écriture du texte précédent, pas du tampon affiché.
      return {ok: sent === change, revision};
    } catch {
      return report();
    } finally {
      if (timer != null) win.clearTimeout(timer);
    }
  }

  const enqueue = (clear: boolean, expectedChange?: number) => {
    queue = queue.then(() => expectedChange !== undefined && expectedChange !== change
      ? {ok: false} : send(clear));
    return queue;
  };

  // Vrai seulement si le fichier porte exactement ce qui est à l'écran.
  const save = async (): Promise<boolean> => {
    try {
      const previous = queue;
      if (!await options.save?.() || options.isDirty()) return false;
      // Un premier effacement a pu échouer alors que le fichier était déjà
      // enregistré. Dans ce cas la session ne republie pas la transition.
      if (queue === previous && mayExist) await enqueue(true);
      const result = await queue;
      if (options.isDirty() || mayExist || (queue !== previous && !result.ok)) return false;
      if (lastPublished === true) publish(false);
      return true;
    } catch { return false; }
  };

  const cancelTimer = (): void => {
    if (timer !== null) win.clearTimeout(timer);
    timer = null;
  };

  const publish = (dirty: boolean): void => {
    if (!path || lastPublished === dirty) return;
    lastPublished = dirty;
    try { options.postToHost?.({type: "atelier-dirty", dirty, path}); } catch { /* hôte absent (page autonome) */ }
  };

  const schedule = (baseChanged: boolean): void => {
    if (!path || !options.isDirty() || (baseChanged && discarded)) return;
    change++;
    if (watched) {
      watched = false;
      try { options.postToHost?.({type: "atelier-draft-invalidated", path}); } catch { /* fenêtre partie */ }
    }
    discarded = false;
    // Annuler pendant ⌘S peut remettre le texte d’avant à l’écran. Son
    // brouillon sur l’ancienne base serait alors pris pour un tampon intact.
    if (baseChanged) {
      confirmedBase = null;
      cancelTimer();
    }
    if (timer !== null) return;
    timer = win.setTimeout(() => {
      timer = null;
      void enqueue(false);
    }, baseChanged ? 0 : delayMs);
  };

  const keeper: DraftKeeper = {
    noteChange: () => schedule(false),
    baseChanged: () => schedule(true),
    setDirty(dirty: boolean): void {
      if (dirty) {
        publish(true);
        // Une nouvelle frappe après « Fermer sans enregistrer » (onglet
        // finalement gardé) rouvre le filet.
        discarded = false;
        keeper.noteChange();
        return;
      }
      cancelTimer();
      confirmedBase = null;
      if (!mayExist) { publish(false); return; }
      void enqueue(true).then((reply) => {
        if (reply.ok && !options.isDirty()) publish(false);
      });
    },
    async restore(adopt): Promise<DraftRestoreResult> {
      let draft: DocumentDraft | null = null;
      const initial = revision;
      let restoredRevision = "";
      if (path) {
        try {
          const response = await fetchImpl(`/draft?path=${encodeURIComponent(path)}`);
          if (!response.ok) { report(response.status); return {outcome: "none", savedAt: null}; }
          const result = await response.json();
          if (result?.ok !== true || typeof result.revision !== "string"
            || (result.revision === "" ? result.draft !== null : typeof result.draft?.text !== "string")) {
            throw new Error("Invalid draft");
          }
          // Une écriture locale a pu être confirmée avant cette lecture.
          if (revision !== initial) return {outcome: "none", savedAt: null};
          restoredRevision = result.revision;
          draft = result.draft;
        } catch {
          report();
          return {outcome: "none", savedAt: null};
        }
      }
      const outcome = adopt(draft);
      if (outcome === "deferred") {
        report(409);
        publish(options.isDirty());
        return {outcome: "none", savedAt: null};
      }
      revision = restoredRevision;
      confirmedBase = null;
      if (draft) mayExist = true;
      if (outcome === "none" && draft) void enqueue(true);
      publish(options.isDirty());
      return {outcome, savedAt: draft && Number.isFinite(Number(draft.savedAt)) ? Number(draft.savedAt) : null};
    },
    async flush(): Promise<DraftReply> {
      // Seule la confirmation de sortie attend le fichier. Le brouillon
      // périodique continue de protéger la frappe si le disque tarde.
      try {
        let pending = options.pendingWrite?.();
        while (pending) { await pending; pending = options.pendingWrite?.(); }
      } catch { return report(); }
      cancelTimer();
      const dirty = options.isDirty();
      const reply = await enqueue(!dirty && mayExist);
      return options.pendingWrite?.() || dirty !== options.isDirty() ? {ok: false} : reply;
    },
    async discard(): Promise<DraftReply> {
      discarded = true;
      cancelTimer();
      // Capturer la frappe à la demande, avant d’attendre l’écriture précédente.
      const reply = await enqueue(true, change);
      if (!reply.ok) discarded = false;
      return reply;
    },
    announce(): void {
      lastPublished = null;
      publish(options.isDirty());
    },
  };

  // Dernière chance quand l'iframe est démontée ou la page quittée.
  win.addEventListener("pagehide", () => {
    if (!path || discarded || !options.isDirty() || change === confirmed) return;
    cancelTimer();
    // Aucune possibilité de réessayer à la sortie. Envoyer une copie autonome.
    const body = JSON.stringify(snapshot());
    try {
      void fetchImpl("/draft", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body,
        // Au plus trois octets par unité UTF-16. Ne mesurer que les cas ambigus.
        keepalive: body.length * 3 < KEEPALIVE_LIMIT || (
          body.length < KEEPALIVE_LIMIT && typeof TextEncoder !== "undefined"
          && new TextEncoder().encode(body).byteLength < KEEPALIVE_LIMIT
        ),
      }).catch(() => undefined);
    } catch { /* la page part : rien d'autre à faire */ }
  });
  // Page ouverte seule dans un navigateur : l'invite native du navigateur.
  win.addEventListener("beforeunload", (event) => {
    if (win.self !== win.top || discarded || !options.isDirty()) return;
    event.preventDefault();
    event.returnValue = "";
  });
  // L'hôte doit pouvoir retenir une sortie avant même de recevoir le premier
  // « modifié ». Il peut redemander ce signal si son écouteur démarre après nous.
  const announceEditor = (): void => {
    if (!path || win.parent === win) return;
    try { options.postToHost?.({type: "atelier-editor-ready", path}); } catch { /* hôte parti */ }
  };
  // Demandes de l'app hôte (seulement de la fenêtre parente) :
  // - `atelier-save-document` : « Enregistrer », à la fermeture ;
  // - `atelier-discard-draft` : « Fermer sans enregistrer » ;
  // - `atelier-flush-draft` : l'iframe va être rechargée ou l'app quittée,
  //   le brouillon doit être sur le serveur AVANT (pas de course avec la page
  //   suivante qui le relit).
  win.addEventListener("message", (event) => {
    if (event.source !== win.parent || win.parent === win) return;
    const data = event.data as {type?: string; requestId?: string} | null;
    const reply = (type: string, extra: DraftReply): void => {
      try { options.postToHost?.({type, path, requestId: data?.requestId, ...extra}); } catch { /* hôte parti */ }
    };
    if (data?.type === "atelier-query-editor") announceEditor();
    else if (data?.type === "atelier-save-document") void save().then((ok) => reply("atelier-document-saved", {ok}));
    else if (data?.type === "atelier-discard-draft") void keeper.discard().then((result) => reply("atelier-draft-discarded", result));
    else if (data?.type === "atelier-flush-draft") void keeper.flush().then((result) => {
      if (result.ok) watched = true;
      reply("atelier-draft-flushed", result);
    });
  });
  announceEditor();
  return keeper;
}

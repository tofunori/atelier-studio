export interface DocumentSnapshot {
  revision?: string;
  sizeWarning?: string;
  text: string;
  mtime: number;
}

export interface DocumentWriteResult {
  revision?: string;
  mtime?: number;
  error?: string;
}

export type DocumentApplyReason = "load" | "external-reload" | "draft";
/** « always » est un alias historique de « when-clean » : depuis l'audit du
 * 2026-10-18, un tampon modifié n'est JAMAIS remplacé par la version disque,
 * quelle que soit la politique (fusion quand elle est possible, conflit
 * signalé sinon). */
export type ExternalReloadPolicy = "always" | "when-clean";

export type DocumentSessionEvent =
  | {kind: "loaded"; snapshot: DocumentSnapshot}
  | {kind: "saved"; snapshot: DocumentSnapshot; previousText: string | null}
  | {kind: "external-reload"; snapshot: DocumentSnapshot; previousText: string}
  /** Version disque fusionnée sur un buffer sale : `previousText` = buffer
   * avant, `text` = buffer après (delta disque appliqué), `snapshot` = disque. */
  | {kind: "external-merge"; snapshot: DocumentSnapshot; previousText: string; text: string}
  /** `snapshot` : version disque qui a provoqué le conflit, la première fois
   * qu'elle est lue — l'éditeur la verse à l'historique, le tampon reste
   * intact. `previousText` : la base connue avant ce conflit. */
  | {kind: "conflict"; message: string; mtime?: number; snapshot?: DocumentSnapshot; previousText?: string | null}
  | {kind: "error"; message: string};

/** Brouillon de secours relu à l'ouverture (route `/draft`). */
export interface DocumentDraft {
  text: string;
  /** Version disque sur laquelle le brouillon a été tapé. */
  base: string | null;
  baseMtime: number | null;
  baseRevision?: string;
  savedAt?: number | null;
}

/** none : rien à restaurer ; restored : brouillon remis tel quel ; merged :
 * brouillon fusionné avec une version disque plus récente ; conflict :
 * brouillon remis, mais le disque a changé sur le même passage — la
 * sauvegarde suivante signalera le conflit au lieu d'écraser. */
export type DraftOutcome = "none" | "restored" | "merged" | "conflict";

export interface DocumentSessionOptions {
  read(): Promise<DocumentSnapshot>;
  /** Sonde légère : mtime seul (route /statfile). Quand fournie, pollOnce ne
   * télécharge le texte complet que si le mtime a réellement bougé. */
  stat?: () => Promise<number | null>;
  write(text: string, mtime: number, revision?: string): Promise<DocumentWriteResult>;
  /** Le document tel qu'il sera enregistré, même quand l'éditeur en montre une
   * vieille version. */
  getText(): string;
  applyText(text: string, reason: DocumentApplyReason): void;
  /** L'écran ne peut pas changer de texte maintenant (vieille version affichée,
   * sélection en cours) : ce qui arrive du disque attend la sonde suivante. */
  busy?(): boolean;
  onEvent?(event: DocumentSessionEvent): void;
  /** Appelé à chaque passage modifié ↔ enregistré (publication vers l'hôte,
   * brouillon de secours). */
  onDirtyChange?(dirty: boolean): void;
  /** Une sauvegarde ou une fusion a déplacé la base du tampon encore modifié. */
  onDraftBaseChange?(): void;
  externalReload?: ExternalReloadPolicy;
  /** Changement disque sur un tampon modifié : l'y fusionner (base =
   * dernière version disque connue, local = buffer, remote = disque). `null`
   * = chevauchement : le buffer reste, un événement `conflict` est émis une
   * fois par version disque. Sans `merge`, le changement disque attend que le
   * tampon soit propre. */
  merge?: (base: string, local: string, remote: string) => string | null;
  /** Sauvegarde refusée (409, fichier changé depuis la base) :
   * - « keep-local » : le tampon reste, le mtime connu avance — un second ⌘S
   *   assumé écrase la version disque (éditeur Markdown) ;
   * - « merge » : la version disque est relue et fusionnée avec le tampon
   *   puis la sauvegarde est rejouée ; si la fusion échoue, le tampon reste,
   *   la version disque devient la base (versée à l'historique par
   *   l'éditeur) et le conflit est signalé — jamais de remplacement. */
  conflictPolicy?: "keep-local" | "merge";
  mtimeEpsilon?: number;
}

export interface DocumentSessionState {
  revision?: string;
  dirty: boolean;
  mtime: number;
  baseline: string | null;
}

export const FILE_GONE_MESSAGE =
  "le fichier n'existe plus sur le disque : enregistre de nouveau pour le recréer avec ce texte";

export const CONFLICT_KEPT_MESSAGE =
  "conflit : le fichier a changé sur le disque au même endroit — tes retouches sont gardées et la version du disque est dans l'historique ; ⌘S de nouveau pour garder ta version";

export interface DraftRestorePlan {
  outcome: DraftOutcome;
  /** Texte à remettre dans l'éditeur (comme tampon modifié). */
  text: string;
  /** Base et mtime connus après restauration : la version disque, sauf en
   * conflit où l'on garde la base du brouillon pour que la sauvegarde
   * suivante voie le conflit au lieu d'écraser. */
  base: string;
  baseMtime: number;
}

/** Décide comment remettre un brouillon de secours sur la version disque
 * fraîchement chargée. Pure : partagée par la session et par l'éditeur
 * Markdown riche (md_studio), qui n'a pas de session. */
export function planDraftRestore(
  draft: DocumentDraft | null | undefined,
  disk: DocumentSnapshot,
  merge?: (base: string, local: string, remote: string) => string | null,
  epsilon = 0.001,
): DraftRestorePlan {
  const none: DraftRestorePlan = {outcome: "none", text: disk.text, base: disk.text, baseMtime: disk.mtime};
  if (!draft || typeof draft.text !== "string" || draft.text === disk.text) return none;
  const baseMtime = Number(draft.baseMtime);
  const hasBase = typeof draft.base === "string";
  const sameBase = hasBase
    ? draft.base === disk.text
    : typeof draft.baseRevision === "string" && disk.revision !== undefined
      ? draft.baseRevision === disk.revision
      : Number.isFinite(baseMtime) && Math.abs(baseMtime - disk.mtime) <= epsilon;
  if (sameBase) return {outcome: "restored", text: draft.text, base: disk.text, baseMtime: disk.mtime};
  if (hasBase && typeof merge === "function") {
    let merged: string | null = null;
    try { merged = merge(draft.base as string, draft.text, disk.text); } catch { merged = null; }
    if (typeof merged === "string") {
      return merged === disk.text ? none : {outcome: "merged", text: merged, base: disk.text, baseMtime: disk.mtime};
    }
  }
  // Le disque a changé sur le passage du brouillon : on remet le brouillon
  // sur SA base, pour que la sonde et la sauvegarde voient le conflit.
  return {
    outcome: "conflict",
    text: draft.text,
    base: hasBase ? draft.base as string : disk.text,
    baseMtime: Number.isFinite(baseMtime) ? baseMtime : disk.mtime,
  };
}

function validSnapshot(value: DocumentSnapshot): DocumentSnapshot {
  if (!value || typeof value.text !== "string" || !Number.isFinite(Number(value.mtime))) {
    throw new Error("Invalid document snapshot");
  }
  return {...value, mtime: Number(value.mtime), revision: value.revision};
}

// Le BOM appartient au fichier, pas à la première ligne sélectionnable dans
// CodeMirror. Les révisions restent celles des octets d'origine, tandis que
// l'historique, la fusion et les brouillons comparent le texte de l'éditeur.
const BOM = "\uFEFF";
const editorText = (text: string, stripBom: boolean): string =>
  (stripBom && text.startsWith(BOM) ? text.slice(1) : text).replace(/\r\n?/g, "\n");

export function fromDisk(snapshot: DocumentSnapshot) {
  const {text} = snapshot;
  const bom = text.startsWith(BOM);
  const breaks = text.includes("\r") ? text.match(/\r\n?|\n/g) : null;
  const newline = breaks?.[0] ?? "\n";
  // Dans un fichier mixte, conserver les séparateurs par position. Les
  // lignes ajoutées à la fin reprennent le premier séparateur du fichier.
  const mixed = breaks?.some(mark => mark !== newline) ? breaks : null;
  return {snapshot: {...snapshot, text: editorText(text, bom)}, format: {bom, newline, mixed}};
}

type DiskView = ReturnType<typeof fromDisk>;

export function toDisk(text: string, {bom, newline, mixed}: DiskView["format"]): string {
  if (mixed) {
    let line = 0;
    text = text.replace(/\n/g, () => mixed[line++] ?? newline);
  } else if (newline !== "\n") text = text.replaceAll("\n", newline);
  return bom ? BOM + text : text;
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** Mots que deux textes n'ont pas en commun. */
function distance(a: string, b: string): number {
  const counts = new Map<string, number>();
  for (const [word] of a.matchAll(/\S+/g)) counts.set(word, (counts.get(word) ?? 0) + 1);
  for (const [word] of b.matchAll(/\S+/g)) counts.set(word, (counts.get(word) ?? 0) - 1);
  let total = 0;
  for (const count of counts.values()) total += Math.abs(count);
  return total;
}

/** Document ouvert dans un éditeur : ce qui est à l'écran, ce que le disque en
 * porte, et ce qui va de l'un à l'autre.
 *
 * Le disque peut être lent, et l'agent y écrit aussi. Trois règles en découlent :
 * - une écriture à la fois ; la suivante part avec la date que la première a
 *   reçue, sinon le serveur la refuserait contre notre propre texte ;
 * - une sonde qui croise une écriture ne conclut rien : elle a pu lire le
 *   disque avant ou après ;
 * - un texte parti sans réponse reste à nous s'il est retrouvé sur le disque. */
export function createDocumentSession(options: DocumentSessionOptions) {
  const state: DocumentSessionState = {dirty: false, mtime: 0, baseline: null};
  const conflictPolicy = options.conflictPolicy || "keep-local";
  const epsilon = options.mtimeEpsilon ?? 0.001;
  const mergeable = typeof options.merge === "function";
  let polling = false;
  let conflictReported: number | null = null;
  /** Écriture en cours, et le ⌘S qui attend derrière elle. */
  let writing: Promise<void> | null = null;
  let nextSave: Promise<boolean> | null = null;
  // Une demande déjà en file ne constitue pas un consentement à écraser la
  // version découverte entre-temps, même si sa date est restée identique.
  let conflicts = 0;
  /** Avance au départ et à la fin de chaque écriture. */
  let turn = 0;
  let unanswered: string[] = [];
  let format: DiskView["format"] = {bom: false, newline: "\n", mixed: null};

  function setDirty(dirty: boolean, baseChanged = false): void {
    const transition = dirty !== state.dirty;
    state.dirty = dirty;
    try {
      if (transition) options.onDirtyChange?.(dirty);
      else if (dirty && baseChanged) options.onDraftBaseChange?.();
    } catch { /* un observateur ne bloque jamais la session */ }
  }

  const known = (mtime: number): boolean => state.revision !== undefined
    ? mtime === state.mtime : Math.abs(mtime - state.mtime) <= epsilon;

  async function read(): Promise<DiskView> {
    return fromDisk(validSnapshot(await options.read()));
  }

  // Une sonde peut être dépassée par une écriture, ou refusée par la
  // fusion. Seule une version acceptée peut changer le format à enregistrer.
  function accept(view: DiskView): DocumentSnapshot {
    format = view.format;
    return view.snapshot;
  }

  function apply(snapshot: DocumentSnapshot, reason: "load" | "external-reload"): void {
    const previousText = state.baseline ?? options.getText();
    options.applyText(snapshot.text, reason);
    state.mtime = snapshot.mtime;
    state.revision = snapshot.revision;
    state.baseline = snapshot.text;
    setDirty(false);
    if (reason === "load") options.onEvent?.({kind: "loaded", snapshot});
    else options.onEvent?.({kind: "external-reload", snapshot, previousText});
  }

  function safeMerge(base: string, local: string, remote: string): string | null {
    if (typeof options.merge !== "function") return null;
    try {
      const merged = options.merge(base, local, remote);
      return typeof merged === "string" ? merged : null;
    } catch {
      return null;
    }
  }

  async function load(): Promise<DocumentSnapshot> {
    try {
      const snapshot = accept(await read());
      apply(snapshot, "load");
      return snapshot;
    } catch (error) {
      options.onEvent?.({kind: "error", message: messageOf(error)});
      throw error;
    }
  }

  /** Une écriture à la fois ; sans attente, elle part tout de suite. */
  async function exclusive<T>(task: () => Promise<T>): Promise<T> {
    const before = writing;
    let done = (): void => undefined;
    const mine = writing = new Promise<void>((resolve) => { done = resolve; });
    if (before) await before;
    turn++;
    try {
      return await task();
    } finally {
      turn++;
      if (writing === mine) writing = null;
      done();
    }
  }

  /** Le disque porte un texte écrit d'ici. */
  function landed(snapshot: DocumentSnapshot): void {
    const previousText = state.baseline;
    state.mtime = snapshot.mtime;
    state.revision = snapshot.revision;
    state.baseline = snapshot.text;
    unanswered = [];
    conflictReported = null;
    // Le tampon a pu bouger pendant l'écriture : il reste alors modifié.
    setDirty(options.getText() !== snapshot.text, previousText !== snapshot.text);
    options.onEvent?.({kind: "saved", snapshot, previousText});
  }

  /** Une écriture restée sans réponse est peut-être arrivée quand même, et
   * l'agent a pu écrire par-dessus : ce que porte le disque dit de quel texte
   * il est parti. Vrai quand c'est le nôtre. */
  function recognize(disk: DocumentSnapshot): boolean {
    if (!unanswered.length) return false;
    const away = (text: string): number => distance(text, disk.text);
    let origin = state.baseline ?? "", best = away(origin);
    for (const text of unanswered) {
      const far = away(text);
      if (far < best) [origin, best] = [text, far];
    }
    if (origin === state.baseline) return false;
    landed({text: origin, mtime: origin === disk.text ? disk.mtime : state.mtime,
      revision: origin === disk.text ? disk.revision : state.revision});
    return true;
  }

  async function send(text: string): Promise<DocumentWriteResult> {
    try {
      const result = await options.write(toDisk(text, format), state.mtime, state.revision);
      if (!result.error && !Number.isFinite(Number(result.mtime))) throw new Error("Invalid save response");
      return result;
    } catch (error) {
      unanswered.push(text);
      const disk = await read().catch(() => null);
      if (disk?.snapshot.text === text) {
        const {mtime, revision} = accept(disk);
        return {mtime, revision};
      }
      throw error;
    }
  }

  /** La version du disque entre dans le tampon modifié. */
  function takeMerge(disk: DocumentSnapshot, local: string, merged: string): void {
    conflictReported = null;
    options.applyText(merged, "external-reload");
    state.mtime = disk.mtime;
    state.revision = disk.revision;
    state.baseline = disk.text;
    setDirty(merged !== disk.text, true);
    options.onEvent?.({kind: "external-merge", snapshot: disk, previousText: local, text: merged});
  }

  /** Version du disque impossible à fusionner : elle est montrée une fois. */
  function reportConflict(message: string, disk: DocumentSnapshot): void {
    const first = conflictReported !== disk.mtime;
    conflictReported = disk.mtime;
    options.onEvent?.({kind: "conflict", message, mtime: disk.mtime, ...(first ? {snapshot: disk, previousText: state.baseline} : {})});
  }

  // 409 au ⌘S. Le tampon est le travail de l'utilisateur : il n'est jamais
  // remplacé par la version disque (perte vécue le 2026-09-11, audit du
  // 2026-10-18 problème 4).
  async function resolveConflict(result: DocumentWriteResult, retry: boolean): Promise<boolean> {
    const mtime = Number(result.mtime);
    if (mtime === 0) {
      state.mtime = 0;
      state.revision = undefined;
      options.onEvent?.({kind: "conflict", message: FILE_GONE_MESSAGE, mtime});
      return false;
    }
    // Un second enregistrement volontaire doit rester conditionné à la
    // version qui a déclenché le conflit, même à date identique.
    if (conflictPolicy !== "merge" && state.revision === undefined) {
      if (Number.isFinite(mtime)) state.mtime = mtime;
      options.onEvent?.({kind: "conflict", message: String(result.error), mtime: result.mtime});
      return false;
    }
    let disk: DocumentSnapshot;
    try { disk = accept(await read()); }
    catch (error) {
      // Par exemple, le fichier est devenu non UTF-8 pendant l'écriture.
      // Rien ne bouge et la garde de la sauvegarde reste armée.
      options.onEvent?.({kind: "error", message: messageOf(error)});
      return false;
    }
    if (conflictPolicy !== "merge") {
      state.mtime = disk.mtime;
      state.revision = disk.revision;
      state.baseline = disk.text;
      options.onEvent?.({kind: "conflict", message: String(result.error), mtime: result.mtime});
      return false;
    }
    const ours = recognize(disk) && state.baseline === disk.text;
    const local = options.getText();
    if (disk.text === local) {
      // Le disque porte déjà exactement ce tampon : rien à écrire.
      if (!ours) landed(disk);
      return true;
    }
    if (ours) return write(local, retry);
    const merged = retry ? safeMerge(state.baseline ?? "", local, disk.text) : null;
    if (merged !== null) {
      takeMerge(disk, local, merged);
      return merged === disk.text || write(merged, false);
    }
    reportConflict(CONFLICT_KEPT_MESSAGE, disk);
    state.mtime = disk.mtime;
    state.revision = disk.revision;
    state.baseline = disk.text;
    return false;
  }

  async function write(text: string, retry: boolean): Promise<boolean> {
    try {
      const result = await send(text);
      if (result.error === "conflit") {
        const resolved = await resolveConflict(result, retry);
        if (!resolved) conflicts++;
        return resolved;
      }
      if (result.error) {
        options.onEvent?.({kind: "error", message: result.error});
        return false;
      }
      landed({text, mtime: Number(result.mtime), revision: result.revision});
      return true;
    } catch (error) {
      options.onEvent?.({kind: "error", message: messageOf(error)});
      return false;
    }
  }

  /** Enregistre le texte du moment. Les ⌘S demandés pendant une écriture en
   * partagent une seule, qui part juste après. */
  async function save(): Promise<boolean> {
    if (state.baseline === null) return false;
    if (nextSave) return nextSave;
    const behind = writing !== null;
    const before = conflicts;
    const saving = exclusive(async () => {
      nextSave = null;
      if (conflicts !== before) return false;
      const text = options.getText();
      if (!behind || text !== state.baseline) return write(text, true);
      setDirty(false);
      return true;
    });
    if (behind) nextSave = saving;
    return saving;
  }

  /** Met `text` à la place du document, sur le disque puis à l'écran (passage
   * refusé, version reprise). Faux si le fichier a changé entre-temps : rien
   * ne bouge, ni le disque ni l'écran. */
  function replace(text: string): Promise<boolean> {
    if (state.baseline === null) return Promise.resolve(false);
    // Une version de l'ancien éditeur peut encore porter le BOM et des CRLF.
    text = editorText(text, format.bom);
    const before = conflicts;
    const previous = options.getText();
    return exclusive(async () => {
      if (conflicts !== before || options.getText() !== previous) return false;
      const result = await send(text);
      if (result.error) return false;
      if (options.getText() !== previous) {
        // La version demandée est arrivée sur disque. Préserver la frappe
        // postérieure et la garder modifiée par rapport à cette nouvelle base.
        landed({text, mtime: Number(result.mtime), revision: result.revision});
        return false;
      }
      options.applyText(text, "load");
      state.mtime = Number(result.mtime);
      state.revision = result.revision;
      state.baseline = text;
      unanswered = [];
      conflictReported = null;
      setDirty(false);
      return true;
    });
  }

  function mergeExternal(view: DiskView): boolean {
    const {snapshot: disk} = view;
    const local = options.getText();
    const merged = safeMerge(state.baseline ?? "", local, disk.text);
    if (merged !== null) {
      takeMerge(accept(view), local, merged);
      return true;
    }
    if (conflictReported !== disk.mtime) reportConflict("modifié sur le disque : fusion impossible avec tes retouches", disk);
    return false;
  }

  async function pollOnce(): Promise<boolean> {
    // Rien à comparer avant la première lecture. Tampon modifié sans fusion
    // possible : le disque attend, la sauvegarde verra le conflit.
    const ready = (): boolean => state.baseline !== null && !writing && !options.busy?.() && (!state.dirty || mergeable);
    if (polling || !ready()) return false;
    const seen = turn;
    polling = true;
    try {
      if (options.stat) {
        const mtime = await options.stat();
        // Sonde en échec : ne rien conclure, retenter au prochain passage.
        if (mtime == null || known(mtime)) return false;
      }
      const view = await read();
      const {snapshot: disk} = view;
      const unchanged = disk.revision !== undefined && disk.revision === state.revision;
      if (seen !== turn || !ready() || !disk.mtime || (known(disk.mtime) && (unchanged || disk.revision === undefined))) return false;
      recognize(disk);
      if (disk.text === state.baseline) {
        accept(view);
        state.mtime = disk.mtime;
        state.revision = disk.revision;
        if (options.getText() === disk.text) setDirty(false);
        return false;
      }
      if (state.dirty) return mergeExternal(view);
      apply(accept(view), "external-reload");
      return true;
    } catch {
      return false;
    } finally {
      polling = false;
    }
  }

  /** Brouillon de secours relu après le chargement : le texte revient comme
   * tampon MODIFIÉ, jamais écrit dans le fichier. À appeler juste après
   * `load()`. */
  function adoptDraft(draft: DocumentDraft | null | undefined): DraftOutcome | "deferred" {
    if (state.baseline === null) return "none";
    // Les anciens brouillons pouvaient inclure le BOM dans leur base et
    // dans le tampon, sauf si la modification de la première ligne l'a ôté.
    if (draft && typeof draft.text === "string") {
      const base = typeof draft.base === "string" ? draft.base : null;
      const legacyBom = base?.startsWith(BOM) ?? format.bom;
      draft = {...draft, text: editorText(draft.text, legacyBom), base: base === null ? null : editorText(base, legacyBom)};
    }
    const plan = planDraftRestore(draft, {text: state.baseline, mtime: state.mtime, revision: state.revision}, options.merge, epsilon);
    if (plan.outcome === "none") return "none";
    // Des mots déjà tapés depuis l'ouverture rejoignent le brouillon.
    const typed = options.getText();
    const text = typed === state.baseline ? plan.text : safeMerge(state.baseline, typed, plan.text);
    // Le gardien conserve alors le brouillon distant et la frappe reste ici.
    if (text === null) return "deferred";
    options.applyText(text, "draft");
    state.baseline = plan.base;
    state.mtime = plan.baseMtime;
    // Un ancien brouillon sans révision ne doit pas hériter de la révision
    // d'un disque divergent, ce qui autoriserait son écrasement.
    if (plan.outcome === "conflict") state.revision = draft?.baseRevision ?? "";
    setDirty(true);
    return plan.outcome;
  }

  return {
    state,
    pendingWrite: () => writing,
    load,
    save,
    replace,
    pollOnce,
    adoptDraft,
    markDirty(): void { setDirty(true); },
    markClean(text = options.getText()): void {
      state.baseline = text;
      setDirty(false);
    },
  };
}

export type DocumentSession = ReturnType<typeof createDocumentSession>;

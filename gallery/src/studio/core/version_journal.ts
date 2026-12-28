import {applySplice, detachExcerpt, JournalTexts, spliceOf, TextShelf, type TextRow} from "./journal_texts";

/** Journal des versions d'un document, tel que l'éditeur le tient : ses pas,
 * les décisions de sa revue, et ce que le serveur n'a pas encore gardé
 * (`rust/crates/atelier-store/src/versions_journal.rs`). Pur : ni réseau, ni
 * stockage, ni horloge — `diff_versions.ts` s'en charge.
 *
 * Règles :
 * - le serveur fait foi pour tout ce qu'il a gardé ; ce qu'il n'a pas encore
 *   reste ici et repart, autant de fois qu'il le faut ;
 * - rejouer un envoi ne change rien : un pas porte son identifiant ;
 * - un élément que le serveur refuse est mis de côté, les suivants passent. */

export interface JournalStep {
  readonly id: string;
  /** Millisecondes ; `null` : date inconnue (très vieux journal). */
  readonly ts: number | null;
  readonly source: string;
  readonly status: string;
  readonly fromHash: string;
  readonly toHash: string;
  readonly before: string;
  readonly after: string;
}

export interface JournalDecision {
  readonly baseHash: string;
  readonly textHash: string;
  readonly accepted: boolean;
  /** Base ajustée : ce qui est accepté y est entré. */
  readonly base: string;
  /** Texte obtenu. */
  readonly text: string;
}

/** Texte de départ, état courant, jalon ou instantané. */
export interface JournalMark {readonly hash: string; readonly ts: number | null; readonly text: string}
export interface JournalAnchor extends JournalMark {readonly kind: string; readonly sha: string}
export interface JournalSnapshot extends JournalMark {readonly label: string}

export interface NewStep {id: string; before: string; after: string; ts: number; source: string; status: string}

/** Un envoi : des opérations, ce qu'elles font garder, les textes cités. */
export interface JournalBatch {readonly ops: readonly object[]; readonly items: readonly Item[]; readonly hashes: readonly string[]}

type Kind = "base" | "milestone" | "step" | "review" | "current";
/** Ce qui reste à faire garder ; `mark` dit dans quel état on l'envoie. */
interface Item {kind: Kind; id: string; mark: string}

/** Le serveur prend au plus 500 opérations à la fois. */
const MAX_OPS = 400;
/** Au-delà, la suite part dans un autre envoi (caractères). */
const MAX_TEXT = 4_000_000;
/** Limite des extraits retenus entre deux écritures du brouillon (caractères). */
const MAX_DRAFT_CHANGES = 512 * 1024;
type DraftRow = [hash: string, head: number, tail: number, middle: string];

const keyOf = (item: Item): string => `${item.kind}:${item.id}:${item.mark}`;
const markOf = (decision: JournalDecision | null | undefined): string =>
  decision ? `${decision.baseHash}:${decision.textHash}:${decision.accepted}` : "";

/** Date d'un journal : un nombre, son écriture, ou rien. */
function dateOf(value: unknown): number | null {
  const ts = typeof value === "string" ? Number(value) : value;
  return typeof ts === "number" && Number.isFinite(ts) ? ts : null;
}

/** Même ordre que le serveur : la date, puis l'identifiant. */
function comesBefore(a: JournalStep, b: JournalStep): boolean {
  const at = a.ts ?? 0, bt = b.ts ?? 0;
  return at < bt || (at === bt && a.id < b.id);
}

export class VersionJournal {
  /** Textes isolés des tout premiers journaux. */
  snapshots: readonly JournalSnapshot[] = [];
  /** Texte de départ : posé une fois, il ne bouge plus. */
  anchor: JournalAnchor | null = null;
  /** « Repartir d'ici » : base d'affichage, sans rien retirer du journal. */
  milestone: JournalMark | null = null;
  /** Dernier texte connu du fichier. */
  current: JournalMark | null = null;
  revision = 0;

  private list: JournalStep[] = [];
  private readonly texts = new JournalTexts();
  /** `null` : décision retirée, le serveur ne le sait pas encore. */
  private readonly review = new Map<string, JournalDecision | null>();
  /** Pas et décisions que le serveur n'a pas (ou plus à jour). */
  private readonly unsentSteps = new Set<string>();
  private readonly unsentReview = new Set<string>();
  /** Ce que le serveur a : texte de départ, état courant, jalon, textes. */
  private kept = {base: false, current: "", milestone: ""};
  private readonly held = new Set<string>();
  /** Éléments refusés, à ne plus proposer. */
  private readonly refused = new Set<string>();
  /** Après un refus, un élément à la fois : on trouve lequel. */
  private careful = false;
  /** Les écarts du brouillon précédent. Un texte peut changer de prédécesseur
   *  lors d’un acquittement partiel, d'une fusion ou d'un pas intercalé. */
  private draftChanges = new Map<string, {from: string; row: DraftRow}>();

  /** Du plus ancien au plus récent. */
  get steps(): readonly JournalStep[] {
    return this.list;
  }

  // ---- ce que l'éditeur y écrit ----

  record(step: NewStep): JournalStep {
    const made = this.stepOf(step.id, this.texts.put(step.before), this.texts.put(step.after), step.ts, step.source, step.status);
    this.insert(made);
    this.unsentSteps.add(made.id);
    return made;
  }

  /** Texte de départ, si le journal n'en a pas encore. */
  anchorAt(text: string, {kind = "session", sha = "", ts = null}: {kind?: string; sha?: string; ts?: number | null} = {}): void {
    if (!this.anchor) this.anchor = this.markAt(this.texts.put(text), ts, {kind, sha});
  }

  setCurrent(text: string, ts: number): void {
    const hash = this.texts.put(text);
    if (this.current?.hash !== hash) this.current = this.markAt(hash, ts);
  }

  setMilestone(text: string, ts: number): void {
    this.milestone = this.markAt(this.texts.put(text), ts);
  }

  decision(id: string): JournalDecision | null {
    return this.review.get(id) ?? null;
  }

  /** `null` retire la décision. */
  decide(id: string, choice: {base: string; text: string; accepted?: boolean} | null): void {
    this.setDecision(id, choice && this.decisionOf(this.texts.put(choice.base), this.texts.put(choice.text), choice.accepted === true));
  }

  /** Le pas est accepté tel qu'il a été écrit. */
  accept(step: JournalStep): void {
    this.setDecision(step.id, this.decisionOf(step.toHash, step.toHash, true));
  }

  private setDecision(id: string, choice: JournalDecision | null): void {
    if (markOf(this.review.get(id)) === markOf(choice)) return;
    this.review.set(id, choice);
    this.unsentReview.add(id);
  }

  /** Lignes par lesquelles un pas a changé le texte : avant, après. */
  gap(step: JournalStep): [string, string] {
    return this.texts.gap(step.fromHash, step.toHash);
  }

  // ---- ce que le serveur en a ----

  /** Le serveur n'a pas encore tout. */
  get waiting(): boolean {
    return this.pending().length > 0;
  }

  /** Prend l'état du serveur (`GET /versions`, ou un 409) et y remet ce qu'il
   * n'a pas encore. Faux si l'état est illisible : rien n'a bougé. */
  absorb(state: unknown): boolean {
    const data = state as Record<string, any> | null;
    if (data?.v !== 3 || !Array.isArray(data.chunks) || !Array.isArray(data.texts) || !Array.isArray(data.interventions)) return false;
    const shelf = new TextShelf(data.chunks as string[], data.texts as TextRow[]);
    const ours = this.steps.filter((step) => this.unsentSteps.has(step.id));
    this.texts.replace(shelf, this.needed(ours));
    this.held.clear();
    for (const hash of shelf.hashes()) this.held.add(hash);
    this.revision = Number(data.revision) || 0;

    const known = new Map(this.steps.map((step) => [step.id, step]));
    // Le serveur connaît un état du fichier qui ne vient pas d'ici.
    const told = data.current && data.current.hash !== this.kept.current ? data.current.hash : null;
    const theirs = (data.interventions as Record<string, any>[]).map((it) => {
      this.unsentSteps.delete(it.id);
      const same = known.get(it.id);
      return same && same.fromHash === it.fromHash && same.toHash === it.toHash && same.status === it.status ? same
        : this.stepOf(it.id, it.fromHash, it.toHash, dateOf(it.ts), it.source, it.status);
    });
    this.list = theirs;
    const seen: [JournalStep, JournalStep][] = [];
    for (const step of ours) {
      if (!this.unsentSteps.has(step.id)) continue;
      const twin = step.toHash === told && theirs.filter((other) => other.toHash === told && !known.has(other.id)).at(-1);
      if (twin) seen.push([step, twin]);
      else this.insert(step);
    }

    this.snapshots = ((data.legacySnapshots ?? []) as Record<string, any>[])
      .map((it) => this.markAt(it.hash, dateOf(it.ts), {label: String(it.label)}));
    const {base, current, milestone} = data;
    this.kept = {base: !!base, current: current?.hash ?? "", milestone: milestone?.hash ?? ""};
    if (base) this.anchor = this.markAt(base.hash, dateOf(base.ts), {kind: base.kind, sha: base.sha || ""});
    this.current = this.later(this.current, current);
    this.milestone = this.later(this.milestone, milestone);
    this.absorbReview((data.review ?? {}) as Record<string, any>);
    for (const [step, twin] of seen) this.merge(step, twin);
    return true;
  }

  /** La même écriture, déjà racontée par une autre vue du document : un pas
   * suffit. Enregistrée ici par l'auteur, elle n'est pas à décider là-bas. */
  private merge(step: JournalStep, twin: JournalStep): void {
    this.unsentSteps.delete(step.id);
    if (step.source === "user-save" && twin.source !== "user-save" && !this.review.has(twin.id)) this.accept(twin);
  }

  /** Le plus récent du nôtre et du leur ; à égalité, le nôtre. */
  private later(ours: JournalMark | null, theirs: Record<string, any> | null | undefined): JournalMark | null {
    if (!theirs || (ours && (dateOf(theirs.ts) ?? 0) <= (ours.ts ?? 0))) return ours;
    return this.markAt(theirs.hash, dateOf(theirs.ts));
  }

  private absorbReview(theirs: Record<string, any>): void {
    const present = new Set(this.steps.map((step) => step.id));
    for (const [id, choice] of Object.entries(theirs)) {
      const kept = this.decisionOf(choice.baseHash, choice.textHash, choice.accepted === true);
      if (!this.unsentReview.has(id)) this.review.set(id, kept);
      else if (markOf(this.review.get(id)) === markOf(kept)) this.unsentReview.delete(id);
    }
    // Une décision ne vaut que pour un pas présent, avec des textes connus.
    for (const [id, choice] of this.review) {
      const gone = !(id in theirs) && !this.unsentReview.has(id);
      const lost = choice !== null && (!this.texts.has(choice.baseHash) || !this.texts.has(choice.textHash));
      if (!gone && !lost && present.has(id)) continue;
      this.review.delete(id);
      this.unsentReview.delete(id);
    }
  }

  /** Prochain envoi ; `null` : le serveur a tout. */
  batch(): JournalBatch | null {
    const ops: object[] = [], items: Item[] = [], hashes: string[] = [];
    let room = MAX_TEXT;
    for (const item of this.pending()) {
      const {op, cites} = this.operation(item);
      const texts: Record<string, string> = {};
      let weight = 0;
      for (const hash of cites) {
        if (this.held.has(hash) || hashes.includes(hash) || hash in texts) continue;
        texts[hash] = this.texts.get(hash);
        weight += texts[hash].length;
      }
      if (items.length && (weight > room || items.length >= (this.careful ? 1 : MAX_OPS))) break;
      hashes.push(...Object.keys(texts));
      room -= weight;
      ops.push({...op, texts});
      items.push(item);
    }
    if (!items.length) this.careful = false;
    return items.length ? {ops, items, hashes} : null;
  }

  /** Le serveur a gardé cet envoi. */
  acknowledge(batch: JournalBatch, revision: number): void {
    this.revision = revision;
    for (const hash of batch.hashes) this.held.add(hash);
    for (const item of batch.items) {
      if (item.kind === "step") this.unsentSteps.delete(item.id);
      else if (item.kind === "base") this.kept.base = true;
      else if (item.kind !== "review") this.kept[item.kind] = item.mark;
      // Décidé autrement pendant l'envoi : la nouvelle décision reste à dire.
      else if (markOf(this.review.get(item.id)) === item.mark) {
        this.unsentReview.delete(item.id);
        if (!item.mark) this.review.delete(item.id);
      }
    }
  }

  /** Le serveur n'a plus ces textes : ils repartiront avec l'envoi. Faux si on
   * venait de les lui donner. */
  resend(hashes: readonly string[]): boolean {
    let some = false;
    for (const hash of hashes) some = this.held.delete(hash) || some;
    return some;
  }

  /** Le serveur ne veut pas de cet envoi. Vrai quand l'élément en cause est
   * trouvé et mis de côté ; sinon la suite part un élément à la fois. */
  refuse(batch: JournalBatch): boolean {
    this.careful = true;
    if (batch.items.length > 1) return false;
    for (const item of batch.items) this.refused.add(keyOf(item));
    return true;
  }

  /** Ce que le serveur n'a pas encore, dans l'ordre où l'envoyer. */
  private pending(): Item[] {
    const items: Item[] = [];
    if (this.anchor && !this.kept.base) items.push({kind: "base", id: "", mark: this.anchor.hash});
    for (const {id} of this.steps) if (this.unsentSteps.has(id)) items.push({kind: "step", id, mark: ""});
    if (this.milestone && this.milestone.hash !== this.kept.milestone) items.push({kind: "milestone", id: "", mark: this.milestone.hash});
    for (const {id} of this.steps) if (this.unsentReview.has(id)) items.push({kind: "review", id, mark: markOf(this.review.get(id))});
    if (this.current && this.current.hash !== this.kept.current) items.push({kind: "current", id: "", mark: this.current.hash});
    return this.refused.size ? items.filter((item) => !this.refused.has(keyOf(item))) : items;
  }

  /** Opération de l'élément, et les textes qu'elle cite. */
  private operation(item: Item): {op: object; cites: string[]} {
    if (item.kind === "step") {
      const {id, fromHash, toHash, ts, source, status} = this.steps.find((step) => step.id === item.id)!;
      return {op: {type: "append", intervention: {id, fromHash, toHash, ts, source, status}}, cites: [fromHash, toHash]};
    }
    if (item.kind === "review") {
      if (!item.mark) return {op: {type: "review", id: item.id, review: null}, cites: []};
      const [baseHash, textHash, accepted] = item.mark.split(":") as [string, string, string];
      const review = {baseHash, textHash, ...(accepted === "true" ? {accepted: true} : {})};
      return {op: {type: "review", id: item.id, review}, cites: [baseHash, textHash]};
    }
    if (item.kind === "base") {
      const {hash, kind, sha, ts} = this.anchor!;
      return {op: {type: "init", base: {hash, kind, sha, ts}}, cites: [hash]};
    }
    const mark = {hash: item.mark, ts: this[item.kind]!.ts};
    return {op: item.kind === "current" ? {type: "set-current", current: mark} : {type: "milestone", milestone: mark}, cites: [item.mark]};
  }

  // ---- le brouillon ----

  /** Ce que le serveur n'a pas encore, à relire si la page se ferme avant sa
   * réponse ; `null` s'il a tout. Chaque texte est dit par rapport au
   * précédent : une sauvegarde n'y pèse qu'une fois le document. */
  draft(): string | null {
    const items = this.pending();
    if (!items.length) {
      this.draftChanges.clear();
      return null;
    }
    const waits = (kind: Kind): boolean => items.some((item) => item.kind === kind);
    const waiting = new Set(items.map((item) => item.id));
    const steps = this.steps.filter((step) => this.unsentSteps.has(step.id) && waiting.has(step.id));
    const base = waits("base") ? this.anchor : null;
    const milestone = waits("milestone") ? this.milestone : null;
    const current = waits("current") ? this.current : null;
    const review = Object.fromEntries([...this.unsentReview].map((id) => [id, markOf(this.review.get(id))]));

    const hashes = new Set(steps.flatMap((step) => [step.fromHash, step.toHash]));
    for (const mark of [base, milestone, current]) if (mark) hashes.add(mark.hash);
    for (const hash of Object.values(review).flatMap((mark) => mark.split(":", 2))) {
      if (!this.held.has(hash) && this.texts.has(hash)) hashes.add(hash);
    }
    const texts = this.draftRows(hashes);
    const mark = (at: JournalMark | null): object | null => at && {hash: at.hash, ts: at.ts};
    return JSON.stringify({
      v: 3, texts, review,
      steps: steps.map(({id, fromHash, toHash, ts, source, status}) => ({id, fromHash, toHash, ts, source, status})),
      base: base && {...mark(base), kind: base.kind, sha: base.sha},
      milestone: mark(milestone), current: mark(current),
    });
  }

  /** Hors ligne, une retouche s’ajoute à la suite des précédentes. Ne pas
   *  reconstruire et comparer tous les textes du chapitre à chaque ⌘S.
   *  La première ligne porte le document entier, les autres son écart. */
  private draftRows(hashes: Set<string>): DraftRow[] {
    const next = new Map<string, {from: string; row: DraftRow}>();
    const rows: DraftRow[] = [];
    let from = "", room = MAX_DRAFT_CHANGES;
    let previous: string | undefined;
    for (const hash of hashes) {
      const old = this.draftChanges.get(hash);
      let row: DraftRow;
      if (!from) {
        previous = this.texts.get(hash);
        row = [hash, 0, 0, previous];
      } else if (old?.from === from) {
        previous = undefined;
        row = old.row;
      } else {
        const before = previous ?? this.texts.get(from);
        previous = this.texts.get(hash);
        const {head, tail, middle} = spliceOf(before, previous);
        row = [hash, head, tail, middle.length <= room ? detachExcerpt(middle) : middle];
      }
      if (from && row[3].length <= room) {
        next.set(hash, {from, row});
        room -= row[3].length;
      }
      rows.push(row);
      from = hash;
    }
    this.draftChanges = next;
    return rows;
  }

  /** Reprend un brouillon laissé par une autre page du même document. Si elle
   * est encore ouverte et l'envoie aussi, le serveur reconnaîtra ses pas. */
  absorbDraft(raw: string): boolean {
    let data: Record<string, any>;
    try { data = JSON.parse(raw); } catch { return false; }
    if (data?.v !== 3 || !Array.isArray(data.texts) || !Array.isArray(data.steps)) return false;
    let before = "";
    for (const [hash, head, tail, middle] of data.texts as [string, number, number, string][]) {
      before = applySplice(before, {head, tail, middle});
      if (this.texts.put(before) !== hash) return false;
    }
    const known = new Set(this.steps.map((step) => step.id));
    for (const it of data.steps) {
      if (known.has(it.id) || !this.texts.has(it.fromHash) || !this.texts.has(it.toHash)) continue;
      this.insert(this.stepOf(it.id, it.fromHash, it.toHash, dateOf(it.ts), it.source, it.status));
      this.unsentSteps.add(it.id);
    }
    // Sans ses textes, une décision attend l'état du serveur, qui les a.
    for (const [id, mark] of Object.entries(data.review ?? {}) as [string, string][]) {
      if (this.review.has(id)) continue;
      const [base, text, accepted] = mark.split(":");
      this.review.set(id, base && text ? this.decisionOf(base, text, accepted === "true") : null);
      this.unsentReview.add(id);
    }
    const {base, current, milestone} = data;
    if (base) this.anchor ??= this.markAt(base.hash, dateOf(base.ts), {kind: base.kind, sha: base.sha});
    this.milestone = this.later(this.milestone, milestone);
    this.current = this.later(this.current, current);
    return true;
  }

  // ---- fabrique ----

  /** Textes que rien d'autre qu'ici ne garde encore. */
  private needed(steps: readonly JournalStep[]): Set<string> {
    const hashes = [this.anchor, this.milestone, this.current].flatMap((mark) => mark ? [mark.hash] : []);
    for (const step of steps) hashes.push(step.fromHash, step.toHash);
    for (const id of this.unsentReview) {
      const choice = this.review.get(id);
      if (choice) hashes.push(choice.baseHash, choice.textHash);
    }
    return new Set(hashes.filter((hash) => this.texts.has(hash)));
  }

  private insert(step: JournalStep): void {
    let at = this.list.length;
    while (at > 0 && comesBefore(step, this.list[at - 1]!)) at--;
    this.list.splice(at, 0, step);
  }

  private stepOf(id: string, fromHash: string, toHash: string, ts: number | null, source: string, status: string): JournalStep {
    const texts = this.texts;
    return {
      id, ts, source, status, fromHash, toHash,
      get before() { return texts.get(fromHash); },
      get after() { return texts.get(toHash); },
    };
  }

  private decisionOf(baseHash: string, textHash: string, accepted: boolean): JournalDecision {
    const texts = this.texts;
    return {
      baseHash, textHash, accepted,
      get base() { return texts.get(baseHash); },
      get text() { return texts.get(textHash); },
    };
  }

  private markAt(hash: string, ts: number | null): JournalMark;
  private markAt<More extends object>(hash: string, ts: number | null, more: More): JournalMark & More;
  private markAt(hash: string, ts: number | null, more?: object): JournalMark {
    const texts = this.texts;
    return {hash, ts, ...more, get text() { return texts.get(hash); }};
  }
}

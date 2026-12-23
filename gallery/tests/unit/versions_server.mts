// Serveur de versions pour les essais de l'éditeur : mêmes réponses que
// `/versions` (rust/crates/atelier-store/src/versions_journal.rs), en mémoire.
// Le vrai serveur est essayé contre le vrai journal de l'éditeur dans
// diff_suite.mts, étage A.
import {createHash} from "node:crypto";

export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export interface Entry {id: string; before: string; after: string; ts: number | null; source: string; status: string}
export interface Decision {base: string; text: string; accepted?: boolean}
export interface Seed {
  revision?: number;
  base?: string | null;
  baseMeta?: {kind?: string; sha?: string; ts?: number | null};
  entries?: Entry[];
  current?: string | null;
  currentTs?: number;
  milestone?: {text: string; ts: number} | null;
  snapshots?: {text: string; ts: number | null; label: string}[];
  review?: Record<string, Decision>;
}

type Row = Record<string, any>;

export class FakeVersions {
  revision = 0;
  base: Row | null = null;
  current: Row | null = null;
  milestone: Row | null = null;
  steps: Row[] = [];
  snapshots: Row[] = [];
  review: Record<string, Row> = {};
  readonly texts = new Map<string, string>();
  readonly path: string;

  constructor(path = "/x/m.tex", seed: Seed = {}) {
    this.path = path;
    const put = (text: string): string => { const hash = sha256(text); this.texts.set(hash, text); return hash; };
    this.revision = seed.revision ?? 0;
    if (typeof seed.base === "string") this.base = {hash: put(seed.base), kind: "session", sha: "", ts: 1, ...seed.baseMeta};
    this.steps = (seed.entries ?? []).map(({id, before, after, ts, source, status}) => ({id, fromHash: put(before), toHash: put(after), ts, source, status}));
    this.snapshots = (seed.snapshots ?? []).map(({text, ts, label}) => ({hash: put(text), ts, label}));
    if (typeof seed.current === "string") this.current = {hash: put(seed.current), ts: seed.currentTs ?? 2};
    if (seed.milestone) this.milestone = {hash: put(seed.milestone.text), ts: seed.milestone.ts};
    for (const [id, choice] of Object.entries(seed.review ?? {})) {
      this.review[id] = {baseHash: put(choice.base), textHash: put(choice.text), ...(choice.accepted ? {accepted: true} : {})};
    }
  }

  /** Le journal tel que le serveur l'envoie : morceaux partagés, chaque texte
   * dit par rapport au précédent. */
  state(): Row {
    const chunks: string[] = [], numbers = new Map<string, number>();
    let before: number[] = [];
    const texts = [...this.texts].map(([hash, text]) => {
      const list = (text.match(/(?:[^\n]*[^\s][^\n]*\n)*(?:[^\n]*(?:\n|$))/g) ?? []).filter(Boolean).map((piece) => {
        if (!numbers.has(piece)) { numbers.set(piece, chunks.length); chunks.push(piece); }
        return numbers.get(piece)!;
      });
      let head = 0, tail = 0;
      const most = Math.min(before.length, list.length);
      while (head < most && before[head] === list[head]) head++;
      while (tail < most - head && before[before.length - 1 - tail] === list[list.length - 1 - tail]) tail++;
      const row = [head, tail];
      for (const at of list.slice(head, list.length - tail)) {
        const last = row.length - 1;
        if (last > 1 && row[last - 1]! + row[last]! === at) row[last]!++;
        else row.push(at, 1);
      }
      before = list;
      return [hash, row];
    });
    return structuredClone({v: 3, path: this.path, revision: this.revision, base: this.base, current: this.current,
      ...(this.milestone ? {milestone: this.milestone} : {}), interventions: this.steps,
      legacySnapshots: this.snapshots, review: this.review, chunks, texts});
  }

  /** `POST /versions`. */
  post(body: {expectedRevision: number; ops: Row[]}): {status: number; body: Row} {
    if (body.expectedRevision !== this.revision) {
      return {status: 409, body: {ok: false, error: "revision-conflict", revision: this.revision, state: this.state()}};
    }
    const kept = {...this, steps: [...this.steps], review: {...this.review}, texts: new Map(this.texts)};
    const refuse = (status: number, reply: Row) => {
      Object.assign(this, kept);
      return {status, body: {ok: false, ...reply}};
    };
    for (const op of body.ops) {
      for (const [hash, text] of Object.entries<string>(op.texts ?? {})) {
        if (sha256(text) !== hash) return refuse(400, {error: "bad request: invalid text hash"});
        this.texts.set(hash, text);
      }
      if (op.type === "init") this.base ??= op.base;
      else if (op.type === "append") { if (!this.steps.some((step) => step.id === op.intervention.id)) this.steps.push(op.intervention); }
      else if (op.type === "milestone") this.milestone = op.milestone;
      else if (op.type === "set-current") this.current = op.current;
      else if (op.type === "review" && op.review) this.review[op.id] = op.review;
      else if (op.type === "review") delete this.review[op.id];
      else return refuse(400, {error: "bad request: invalid op type"});
    }
    this.steps.sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0) || (a.id < b.id ? -1 : 1));
    this.prune();
    const missing = [...this.cited()].filter((hash) => !this.texts.has(hash));
    if (missing.length) return refuse(422, {error: "missing-texts", hashes: missing});
    this.revision += 1;
    return {status: 200, body: {ok: true, revision: this.revision}};
  }

  /** Pas les plus vieux partis, comme quand le journal se replie. */
  forget(count: number): void {
    this.steps.splice(0, count);
    this.revision += 1;
    this.prune();
  }

  text(hash: string): string {
    return this.texts.get(hash)!;
  }

  private prune(): void {
    const ids = new Set(this.steps.map((step) => step.id));
    for (const id of Object.keys(this.review)) if (!ids.has(id)) delete this.review[id];
    const cited = this.cited();
    for (const hash of this.texts.keys()) if (!cited.has(hash)) this.texts.delete(hash);
  }

  private cited(): Set<string> {
    return new Set([this.base, this.current, this.milestone, ...this.snapshots].flatMap((mark) => mark ? [mark.hash as string] : [])
      .concat(this.steps.flatMap((step) => [step.fromHash, step.toHash]))
      .concat(Object.values(this.review).flatMap((choice) => [choice.baseHash, choice.textHash])));
  }
}

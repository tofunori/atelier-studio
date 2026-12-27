/** Le bouton de l'aller-retour Word : un seul, qui dit la prochaine étape.
 *
 *  « Retour de Camille » apparaît seul quand son .docx arrive dans le projet ;
 *  un clic le lit. Puis son prénom et ce qu'il reste à traiter ; un clic mène
 *  au prochain point. Tout est traité : « Envoyer en Word » ; puis « Chez
 *  Camille », jusqu'à son prochain retour.
 *
 *  Le bouton lit les retours (`POST /review/import`) et choisit la copie à
 *  laquelle les comparer (`POST /review/compare`). Le renvoi est dans
 *  reviewer_send.ts, les notes et le parcours dans annotations.ts. */

import {createStepCard, type CardRow} from "./reviewer_card";
import {comparedTo, shortDate, type ComparedAction, type ImportReport, type ReviewStatus} from "./reviewer_notes";
import {latestRound, reviewStep, type ReviewArrival, type ReviewStep, type WalkNote} from "./reviewer_round";
import {createReviewerSend, type ReviewerSendHost} from "./reviewer_send";

export interface ReviewerStepHost extends Pick<ReviewerSendHost, "window" | "saveSource" | "compile" | "openFile" | "onSent" | "onError"> {
  path: string;
  document: Document;
  readSignal?: AbortSignal;
  walk(): readonly WalkNote[];
  /** Les rondes et le dernier renvoi ; `null` : pas encore lus. */
  status(): ReviewStatus | null;
  /** Un retour vient d'être lu ou relu : ses notes sont dans le store. */
  onRead(): Promise<void>;
  /** Aller au prochain point à traiter. */
  onNext(): void;
}

export interface ReviewerStepController {
  /** Guette les retours : au chargement, puis quand la fenêtre revient. */
  watch(): void;
  /** Redessine le bouton d'après la ronde. */
  sync(): void;
  /** « Importer un retour… » : son .docx, choisi sur le disque. */
  pick(): void;
  /** Ce que Thierry dit de la copie comparée : c'est la bonne, ou une autre. */
  settleCopy(act: ComparedAction["act"]): void;
}

/** Entre deux recherches d'un retour dans le projet. */
const LOOK_EVERY = 30_000;
const DOCX = ".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const escapeHtml = (value: string): string => value.replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;"})[c] || c);

/** « de Camille », « d’Alex ». */
const ofPerson = (name: string): string => /^(?:[aeiouhàâäéèêëîïôöùûüœæ]|y[^aeiou])/i.test(name) ? `d’${name}` : `de ${name}`;

const icon = (paths: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const PLANE = icon('<path d="M21 3 10.5 13.5"/><path d="M21 3 14.4 21l-3.9-7.5L3 9.6 21 3Z"/>');
const CLOCK = icon('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 1.8"/>');

/** Ce qui est fait de la ronde, en anneau. */
function ring(done: number, total: number): string {
  const around = 2 * Math.PI * 9;
  const made = done ? `<circle cx="12" cy="12" r="9" stroke-linecap="round" stroke-dasharray="${(around * done / total).toFixed(1)} ${around.toFixed(1)}" transform="rotate(-90 12 12)"/>` : "";
  return `<svg class="tb-ring" viewBox="0 0 24 24" fill="none" stroke="currentColor" data-icon-stroke="keep" aria-hidden="true"><circle cx="12" cy="12" r="9" opacity=".28"/>${made}</svg>`;
}

export function createReviewerStep(host: ReviewerStepHost): ReviewerStepController {
  const {document: doc, window: win} = host;
  const button = doc.getElementById("reviewBtn") as HTMLButtonElement | null;
  const dismissRow = doc.getElementById("moreReviewDismiss");
  const card = createStepCard(doc, win, button);
  let arrival: ReviewArrival | null = null;
  /** Ce qui se fait en ce moment, en un mot ; rien : le bouton répond. */
  let working = "";
  let lookedAt = 0;
  let drawn = "";

  const step = (): ReviewStep => reviewStep(host.walk(), arrival, host.status() || undefined);

  /** Ce que le bouton montre : sa marque, ses mots, et davantage au survol. */
  function face({kind, name, left, total}: ReviewStep): readonly [mark: string, words: string, title: string] {
    if (working) return ['<span class="texr-spin"></span>', working, ""];
    if (kind === "arrived") {
      const which = [arrival?.name, shortDate(arrival?.date)].filter(Boolean).join(", ");
      return ['<span class="tb-new"></span>', `Retour ${ofPerson(name)}`, `${which} : lire ses retouches et ses commentaires`];
    }
    if (kind === "open") {
      const done = total - left, compared = latestRound(host.status()?.rounds || [])?.sent;
      return [ring(done, total), name, `${done} sur ${total} traité${done > 1 ? "s" : ""} : aller au prochain${compared?.exact ? `\nComparé à ${compared.name}` : ""}`];
    }
    if (kind === "away") {
      const sent = host.status()?.sent;
      return [CLOCK, name ? `Chez ${name}` : "Envoyé", sent ? `${sent.name}, ${shortDate(new Date(sent.at).toISOString())}` : ""];
    }
    return [PLANE, "Envoyer en Word", `Écrire un Word à jour${name ? ` pour ${name}` : ""}`];
  }

  function sync(): void {
    const now = step();
    const [mark, words, title] = face(now);
    const key = JSON.stringify([words, title, now, arrival]);
    if (key === drawn) return;
    drawn = key;
    if (dismissRow) {
      dismissRow.hidden = !arrival;
      dismissRow.textContent = arrival ? `Ignorer ${arrival.name}` : "";
      dismissRow.title = arrival?.name || "";
    }
    if (!button) return;
    const kind = working ? "working" : now.kind;
    button.dataset.step = kind;
    button.hidden = kind === "idle";
    button.setAttribute("aria-busy", String(Boolean(working)));
    button.innerHTML = `${mark}<span class="tb-who">${escapeHtml(words)}</span>${kind === "open" ? `<span class="tb-left">${now.left}</span>` : ""}`;
    button.title = title;
    const opens = {send: "menu", away: "dialog"}[kind as string];
    if (opens) button.setAttribute("aria-haspopup", opens); else button.removeAttribute("aria-haspopup");
  }
  const work = (words = ""): void => { working = words; sync(); };

  async function ask(route: string, query: Record<string, string>, init?: RequestInit): Promise<Record<string, unknown>> {
    const response = await win.fetch(`/review/${route}?${new URLSearchParams({path: host.path, ...query}).toString()}`, init);
    const payload = await response.json() as Record<string, unknown>;
    if (!response.ok) throw Object.assign(new Error(String(payload.error || `HTTP ${response.status}`)), {status: response.status});
    return payload;
  }

  /** Un retour déposé dans le projet, sous n'importe quel nom ? */
  async function look(): Promise<void> {
    if (host.readSignal?.aborted || working || doc.hidden || Date.now() - lookedAt < LOOK_EVERY) return;
    lookedAt = Date.now();
    try {
      const payload = await ask("arrival", {}, host.readSignal ? {signal: host.readSignal} : undefined);
      if (host.readSignal?.aborted) return;
      arrival = payload.arrival as ReviewArrival | null;
    } catch { return; /* au prochain passage */ }
    sync();
  }

  /** Lit un retour, ou le relit en le comparant à une autre copie. */
  async function read(route: "import" | "compare", query: Record<string, string>, body: ArrayBuffer | null = null): Promise<void> {
    if (working) return;
    card.close();
    work("Lecture…");
    try {
      const report = await ask(route, query, {method: "POST", headers: {"Content-Type": "application/octet-stream"}, body}) as unknown as ImportReport;
      arrival = null;
      lookedAt = 0;
      await host.onRead();
      work();
      tell(report, route === "import" ? () => void read(route, {...query, everyone: "true"}, body) : undefined);
    } catch (error) {
      work();
      host.onError(`Retour non lu : ${error instanceof Error ? error.message : String(error)}`);
    }
    void look();
  }

  /** Ce que la lecture laisse à dire : le plus souvent rien, le premier point
   *  s'ouvre. */
  function tell(report: ImportReport, everyone?: () => void): void {
    if (report.yours) { say("Tout y est signé de ton nom.", everyone && [{label: "Reprendre quand même", run: everyone}]); return; }
    if (!report.added && !report.settled) { say("Rien de neuf dans ce fichier."); return; }
    const compared = comparedTo(report.round);
    if (compared && !report.round.sent?.exact) say(compared.text, compared.actions.map(({act, label}) => ({label, run: () => settleCopy(act)})));
  }
  const say = (text: string, rows: readonly CardRow[] = []): void => card.open({says: [{text}], rows, news: true});

  // ---- Fichiers : choisis sur le disque, ou lâchés sur le bouton -----------
  const input = doc.createElement("input");
  input.type = "file";
  input.accept = DOCX;
  input.hidden = true;
  doc.body.append(input);
  let chosen: (file: File) => void = () => undefined;
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    input.value = "";
    if (file) chosen(file);
  });
  const choose = (then: (file: File) => void): void => { chosen = then; input.click(); };
  const readFile = async (file: File): Promise<void> => read("import", {name: file.name}, await file.arrayBuffer());
  const pick = (): void => choose(file => void readFile(file));
  const send = createReviewerSend({...host, card, ask, choose, working: work});

  function settleCopy(act: ComparedAction["act"]): void {
    const rev = latestRound(host.status()?.rounds || [])?.rev;
    if (!rev) return;
    if (act === "confirm") { void read("compare", {rev}); return; }
    choose(file => void file.arrayBuffer().then(bytes => read("compare", {rev, name: file.name}, bytes)));
  }

  doc.addEventListener("atelier-review-import", pick);
  doc.addEventListener("atelier-review-send", () => { if (!working) send.menu(doc.getElementById("moreBtn")); });
  dismissRow?.addEventListener("click", () => {
    const id = arrival?.id;
    if (!id) return;
    arrival = null;
    sync();
    void win.fetch("/review/dismiss", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({path: host.path, arrival: id})})
      .catch(() => undefined);
  });
  if (button) {
    button.addEventListener("click", () => {
      if (working) return;
      if (card.asks()) { card.close(); return; }
      const {kind} = step(), sent = host.status()?.sent;
      if (arrival) void read("import", {name: arrival.name, arrival: arrival.id});
      else if (kind === "send") send.menu();
      else if (kind === "away" && sent) send.show(sent, [{label: "Importer son retour…", apart: true, run: pick}, {label: "Refaire…", run: () => send.menu()}]);
      else host.onNext();
    });
    const carried = (event: DragEvent): boolean => Boolean(event.dataTransfer?.types.includes("Files"));
    button.addEventListener("dragover", event => {
      if (!carried(event)) return;
      event.preventDefault();
      button.classList.add("is-drop");
    });
    button.addEventListener("dragleave", () => button.classList.remove("is-drop"));
    button.addEventListener("drop", event => {
      button.classList.remove("is-drop");
      if (!carried(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const file = [...event.dataTransfer?.files || []].find(({name}) => name.toLowerCase().endsWith(".docx"));
      if (file) void readFile(file);
      else host.onError("Son retour est un fichier Word (.docx).");
    });
  }
  function watch(): void {
    const signal = host.readSignal;
    if (signal?.aborted) return;
    const inspect = () => void look();
    win.addEventListener("focus", inspect, {signal});
    doc.addEventListener("visibilitychange", inspect, {signal});
    const timer = win.setInterval(inspect, 2 * LOOK_EVERY);
    signal?.addEventListener("abort", () => win.clearInterval(timer), {once: true});
    void look();
  }

  return {watch, sync, pick, settleCopy};
}

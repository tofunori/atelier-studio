/** Le bouton de l'aller-retour Word : un seul, qui dit la prochaine étape.
 *
 *  « Retour de Camille » apparaît seul quand son .docx arrive dans le projet ;
 *  un clic le lit. Puis son prénom et ce qu'il reste à traiter ; un clic mène
 *  au prochain point. Le bouton lit les retours (`POST /review/import`) et
 *  choisit la copie à laquelle les comparer (`POST /review/compare`) ; les
 *  notes et le parcours appartiennent à annotations.ts. */

import {comparedTo, reviewerName, shortDate, type ComparedAction, type ImportReport, type ReviewRound} from "./reviewer_notes";
import {latestRound, reviewStep, type ReviewArrival, type WalkNote} from "./reviewer_round";

export interface ReviewerStepHost {
  path: string;
  document: Document;
  window: Window;
  walk(): readonly WalkNote[];
  rounds(): readonly ReviewRound[];
  /** Un retour vient d'être lu ou relu : ses notes sont dans le store. */
  onRead(): Promise<void>;
  /** Aller au prochain point à traiter. */
  onNext(): void;
  onError(message: string): void;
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
  let arrival: ReviewArrival | null = null;
  let reading = false;
  let lookedAt = 0;
  let drawn = "";

  function sync(): void {
    const step = reviewStep(host.walk(), arrival);
    const round = latestRound(host.rounds());
    const key = JSON.stringify([reading, step, arrival, round]);
    if (key === drawn) return;
    drawn = key;
    if (dismissRow) {
      dismissRow.hidden = !arrival;
      dismissRow.textContent = arrival ? `Ignorer ${arrival.name}` : "";
      dismissRow.title = arrival?.name || "";
    }
    if (!button) return;
    button.hidden = !reading && step.kind === "idle";
    button.classList.toggle("is-reading", reading);
    button.setAttribute("aria-busy", String(reading));
    const done = step.total - step.left;
    if (reading) {
      button.innerHTML = '<span class="texr-spin"></span><span class="tb-who">Lecture…</span>';
      button.title = "";
    } else if (step.kind === "arrived") {
      button.innerHTML = `<span class="tb-new"></span><span class="tb-who">Retour ${escapeHtml(ofPerson(step.name))}</span>`;
      button.title = `${[arrival?.name, shortDate(arrival?.date)].filter(Boolean).join(", ")} : lire ses retouches et ses commentaires`;
    } else {
      button.innerHTML = `${ring(done, step.total)}<span class="tb-who">${escapeHtml(step.name)}</span><span class="tb-left">${step.left}</span>`;
      button.title = `${done} sur ${step.total} traité${done > 1 ? "s" : ""} : aller au prochain${round?.sent?.exact ? `\nComparé à ${round.sent.name}` : ""}`;
    }
  }

  async function ask(route: string, query: Record<string, string>, init?: RequestInit): Promise<Record<string, unknown>> {
    const response = await win.fetch(`/review/${route}?${new URLSearchParams({path: host.path, ...query}).toString()}`, init);
    const payload = await response.json() as Record<string, unknown>;
    if (!response.ok || !payload.ok) throw new Error(String(payload.error || `HTTP ${response.status}`));
    return payload;
  }

  /** Un retour déposé dans le projet, sous n'importe quel nom ? */
  async function look(): Promise<void> {
    if (reading || doc.hidden || Date.now() - lookedAt < LOOK_EVERY) return;
    lookedAt = Date.now();
    try { arrival = (await ask("arrival", {})).arrival as ReviewArrival | null; } catch { return; /* au prochain passage */ }
    sync();
  }

  /** Lit un retour, ou le relit en le comparant à une autre copie. */
  async function read(route: "import" | "compare", query: Record<string, string>, body: ArrayBuffer | null = null): Promise<void> {
    if (reading) return;
    reading = true;
    hush();
    sync();
    try {
      const report = await ask(route, query, {method: "POST", headers: {"Content-Type": "application/octet-stream"}, body}) as unknown as ImportReport;
      arrival = null;
      lookedAt = 0;
      await host.onRead();
      reading = false;
      sync();
      tell(report, route === "import" ? () => void read(route, {...query, everyone: "true"}, body) : undefined);
    } catch (error) {
      reading = false;
      sync();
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

  // ---- Une phrase sous le bouton, le temps de la lire ----------------------
  let card: HTMLElement | null = null;
  let cardTimer = 0;
  function hush(): void {
    win.clearTimeout(cardTimer);
    card?.remove();
    card = null;
  }
  function say(text: string, actions: ReadonlyArray<{label: string; run(): void}> = []): void {
    hush();
    const anchor = [button, doc.getElementById("moreBtn")].find(element => element?.offsetParent)?.getBoundingClientRect();
    card = doc.createElement("div");
    card.className = "tb-say";
    card.setAttribute("role", "status");
    card.textContent = text;
    for (const {label, run} of actions) {
      const action = doc.createElement("button");
      action.type = "button";
      action.className = "texr-ghost";
      action.textContent = label;
      action.onclick = () => { hush(); run(); };
      card.append(action);
    }
    doc.body.append(card);
    card.style.top = `${Math.round((anchor?.bottom || 0) + 4)}px`;
    card.style.right = `${Math.max(8, Math.round(doc.documentElement.clientWidth - (anchor?.right || 0)))}px`;
    if (!actions.length) cardTimer = win.setTimeout(hush, 6000);
  }
  doc.addEventListener("pointerdown", event => { if (card && !card.contains(event.target as Node | null)) hush(); });
  doc.addEventListener("keydown", event => { if (event.key === "Escape") hush(); });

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

  function settleCopy(act: ComparedAction["act"]): void {
    const rev = latestRound(host.rounds())?.rev;
    if (!rev) return;
    if (act === "confirm") { void read("compare", {rev}); return; }
    choose(file => void file.arrayBuffer().then(bytes => read("compare", {rev, name: file.name}, bytes)));
  }

  doc.addEventListener("atelier-review-import", pick);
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
      if (reading) return;
      if (arrival) void read("import", {name: arrival.name, arrival: arrival.id});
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
    win.addEventListener("focus", () => void look());
    doc.addEventListener("visibilitychange", () => void look());
    win.setInterval(() => void look(), 2 * LOOK_EVERY);
    void look();
  }

  return {watch, sync, pick, settleCopy};
}

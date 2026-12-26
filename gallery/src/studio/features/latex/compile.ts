import {plainCodeWords, type CodeWords} from "../../core/code_words";
import type {StudioEditor, StudioLineDiagnostic, StudioLineFollower} from "../../core/editor_contract";
import {texPreflight, type LatexPreflightIssue} from "./preflight";

/** Un problème de compilation, lu par le serveur dans les journaux de TeX, de
 *  la bibliographie ou de tectonic (`atelier-gallery/src/tex_log.rs`), puis
 *  expliqué d'après les sources (`tex_fault.rs`). */
export interface LatexIssue {
  severity: "error" | "warning";
  /** Ce que TeX en a dit. */
  message: string;
  /** Ce que ça veut dire, et quoi faire. */
  text?: CodeWords;
  hint?: CodeWords;
  line?: number | null;
  /** Le mot en cause et sa colonne, puis ce qui le remplacerait (vide : il est en trop). */
  word?: string;
  from?: number;
  fix?: string | null;
  /** Fichier tel que le journal l'écrit (`./chapitres/un.tex`). */
  file?: string | null;
  /** La place que nomme le journal, quand la faute est ailleurs. */
  log?: {file?: string | null; line?: number | null};
  /** Le même, à afficher : relatif au document principal. */
  name?: string | null;
  /** Fichier du projet à ouvrir ; `null` hors du projet. */
  source?: string | null;
  /** C'est le fichier ouvert dans ce panneau. */
  sameFile?: boolean;
}

export interface LatexCompileResponse {
  ok?: boolean;
  pdf?: string;
  log?: string;
  error?: string;
  /** Erreurs d'abord, puis avertissements. */
  issues?: LatexIssue[];
  /** `toolchain-missing` : ni latexmk ni tectonic sur cette machine ;
   *  `toolchain-download-failed` : le premier téléchargement de tectonic a
   *  échoué (réseau), rien n'a été installé. */
  reason?: string;
  /** Échec qui a laissé intact le PDF d'avant : l'aperçu reste valide. */
  stale?: boolean;
  /** Date (s) du PDF gardé, quand `stale`. */
  pdfMtime?: number;
}

/** `GET /compile/progress` : passe et page en cours, lues dans le flux de
 *  latexmk ou de tectonic par le serveur Rust. */
export interface LatexCompileProgress {
  running: boolean;
  pass?: number;
  page?: number;
  stage?: string;
  elapsed?: number;
}

/** Libellé de la pastille pendant la compilation. Sans progression connue,
 *  le compteur de secondes d'avant. */
export function compileProgressLabel(progress: LatexCompileProgress | null, seconds: number): string {
  const pass = progress?.running ? Number(progress.pass) || 0 : 0;
  const page = progress?.running ? Number(progress.page) || 0 : 0;
  if (progress?.running && progress.stage === "bib") return "compilation · bibliographie";
  if (progress?.running && progress.stage === "index") return "compilation · index";
  if (pass && page) return `compilation · passe ${pass} · page ${page}`;
  if (pass) return `compilation · passe ${pass}`;
  return seconds > 0 ? `compilation… ${seconds} s` : "compilation…";
}

export interface LatexCompileLog {
  ok: boolean;
  log: string;
  /** Un échec en a toujours au moins un. */
  issues: LatexIssue[];
  errors: number;
  warnings: number;
}

/** Problèmes à montrer dans l'éditeur : ceux du fichier ouvert, pas ceux d'un
 *  autre chapitre à la même ligne. Le texte a pu changer pendant que TeX lisait
 *  l'autre (`lines`) : un mot retouché depuis n'est plus en cause. */
export function editorDiagnostics(
  issues: readonly LatexIssue[],
  editor?: Pick<StudioEditor, "getLine"> | null,
  lines?: Pick<StudioLineFollower, "nowAt"> | null,
): StudioLineDiagnostic[] {
  return issues.flatMap(({sameFile, line, from = 0, word, fix, message, severity, text, hint}) => {
    if (!sameFile || !line) return [];
    const place = lines?.nowAt({line: line - 1, ch: from}) ?? {line: line - 1, ch: from};
    if (word && editor && !editor.getLine(place.line).startsWith(word, place.ch)) return [];
    return [{line: place.line + 1, from: place.ch, word, fix, message, severity, text, hint}];
  });
}

/** Vrai si un clic peut y mener : une ligne d'un fichier du projet. */
export function issueOpens({line, sameFile, source}: LatexIssue): boolean {
  return Boolean(line && (sameFile || source));
}

const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** « un.tex · l. 5 », avec son dossier quand un autre problème vient d'un
 *  fichier du même nom. */
export function issuePlace({line, name}: LatexIssue, among: readonly LatexIssue[] = []): string {
  if (!line) return "";
  if (!name) return `l. ${line}`;
  const file = baseName(name), twin = among.some((other) => other.name && other.name !== name && baseName(other.name) === file);
  return `${twin ? name : file} · l. ${line}`;
}

/** Un problème en une phrase, pour le chat : expliqué, puis tel que TeX l'a dit. */
export function issueSentence({line, name, message, text, hint}: LatexIssue): string {
  const place = line && name ? `${name}, l. ${line} : ` : "";
  if (!text) return place + message;
  const told = plainCodeWords(text);
  return `${place}${told}${hint?.length ? `. ${plainCodeWords(hint)}` : ""}${told === message ? "" : ` (${message})`}`;
}

export type CompileChipKind = "run" | "ok" | "err";
export type CompileStateKind = "dirty" | "ok" | "err";

export interface LatexCompileCoordinatorOptions {
  isTex: boolean;
  getText(): string;
  isDirty(): boolean;
  save(): Promise<unknown>;
  /** Le réglage a pu changer pendant une compilation précédente. */
  autoEnabled?(): boolean;
  requestCompile(force?: boolean): Promise<LatexCompileResponse>;
  revealIssue(issue: LatexPreflightIssue): void;
  setState(kind: CompileStateKind, message: string): void;
  setChip(kind: CompileChipKind, message: string): void;
  renderLog(log: LatexCompileLog): void;
  onCompiled(response: LatexCompileResponse): void;
  /** Progression du serveur, interrogée chaque seconde pendant la compilation. */
  requestProgress?(): Promise<LatexCompileProgress | null>;
  /** Progression reçue (`null` à la fin de la compilation). */
  onProgress?(progress: LatexCompileProgress | null): void;
  /** Échec avec le PDF d'avant intact (`stale`) ; `null` après un succès. */
  onStale?(response: LatexCompileResponse | null): void;
  now?: () => number;
  clockLabel?: () => string;
  startInterval?: (callback: () => void, milliseconds: number) => number;
  stopInterval?: (handle: number) => void;
}

export interface LatexCompileCoordinator {
  /** `auto` : déclenchement automatique (sauvegarde, passage d'agent) — la
   * pastille rend compte, mais ni le curseur ni la barre d'état du document
   * ne sont dérangés. */
  compile(auto?: boolean, force?: boolean): Promise<void>;
  dispose(): void;
}

export function analyzeCompileResponse(response: LatexCompileResponse): LatexCompileLog {
  const ok = Boolean(response.ok);
  const issues = [...(response.issues ?? [])];
  if (!ok && !issues.some(({severity}) => severity === "error")) {
    issues.unshift({severity: "error", message: response.error || "Échec de la compilation — voir le journal."});
  }
  const errors = issues.filter(({severity}) => severity === "error").length;
  return {ok, log: String(response.log || response.error || ""), issues, errors, warnings: issues.length - errors};
}

/** Faute vue avant même de compiler, dans le texte à l'écran. */
function preflightLog({line, msg}: LatexPreflightIssue): LatexCompileLog {
  return analyzeCompileResponse({
    ok: false,
    log: `l. ${line} : ${msg}`,
    issues: [{severity: "error", message: msg, line, sameFile: true}],
  });
}

export function createLatexCompileCoordinator(
  options: LatexCompileCoordinatorOptions,
): LatexCompileCoordinator {
  const now = options.now || Date.now;
  const clockLabel = options.clockLabel || (() =>
    new Date().toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"}));
  const startInterval = options.startInterval || ((callback: () => void, milliseconds: number) =>
    window.setInterval(callback, milliseconds));
  const stopInterval = options.stopInterval || ((handle: number) => window.clearInterval(handle));
  let inFlight: Promise<void> | null = null;
  let runningSource = "";
  let pending: {auto: boolean; force: boolean} | null = null;
  let disposed = false;
  let lastPreflightAt = 0;
  let startedAt = 0;
  let tick: number | null = null;

  let polling = false;
  const stopTick = (): void => {
    if (tick !== null) stopInterval(tick);
    if (tick !== null) options.onProgress?.(null);
    tick = null;
  };
  const setChip = (kind: CompileChipKind, message: string): void => {
    if (kind !== "run") stopTick();
    options.setChip(kind, message);
  };
  const startChip = (): void => {
    stopTick();
    startedAt = now();
    options.setChip("run", "compilation…");
    tick = startInterval(() => {
      const seconds = Math.round((now() - startedAt) / 1000);
      if (!options.requestProgress) {
        options.setChip("run", compileProgressLabel(null, seconds));
        return;
      }
      if (polling) return;
      polling = true;
      const handle = tick;
      void options.requestProgress()
        .catch(() => null)
        .then((progress) => {
          // Réponse arrivée après la fin : la pastille porte déjà le résultat.
          if (tick === null || tick !== handle) return;
          options.setChip("run", compileProgressLabel(progress, Math.round((now() - startedAt) / 1000)));
          if (progress?.running) options.onProgress?.(progress);
        })
        .finally(() => { polling = false; });
    }, 1000);
  };

  const run = async (auto: boolean, force: boolean): Promise<void> => {
        // Le mode automatique compile ce qui a été enregistré. Les
        // retouches depuis le dernier ⌘S attendent le prochain ⌘S.
        if (auto && (options.autoEnabled?.() === false || options.isDirty())) return;
        if (options.isDirty()) {
          const saved = await options.save();
          if (disposed) return;
          if (!saved) {
            // La session a affiché la cause (conflit, taille, encodage…).
            options.renderLog(analyzeCompileResponse({ok: false, error: "Sauvegarde refusée — compilation annulée"}));
            setChip("err", "sauvegarde refusée — compilation annulée");
            return;
          }
          if (options.isDirty()) {
            // Les lignes de l’éditeur ne décrivent plus le fichier que TeX
            // lirait. Ne pas leur appliquer ses diagnostics ou son SyncTeX.
            const message = "Le texte a changé pendant la sauvegarde. Relancez la compilation.";
            options.renderLog(analyzeCompileResponse({ok: false, error: message}));
            setChip("err", "texte modifié — relancer la compilation");
            options.setState("err", message);
            return;
          }
        }

        if (options.isTex) {
          const issue = texPreflight(options.getText());
          const checkedAt = now();
          // Mode auto : la pastille suffit. Ni revealIssue (qui déplacerait le
          // curseur et le défilement sous les doigts de l'utilisateur pendant
          // qu'un agent travaille), ni prise de la barre d'état du document.
          if (issue && auto) {
            options.renderLog(preflightLog(issue));
            setChip("err", `L.${issue.line} : ${issue.msg}`);
            return;
          }
          if (issue && checkedAt - lastPreflightAt > 8000) {
            lastPreflightAt = checkedAt;
            options.revealIssue(issue);
            options.renderLog(preflightLog(issue));
            setChip("err", `L.${issue.line} : ${issue.msg}`);
            options.setState("err", `L.${issue.line} : ${issue.msg} — re-⌘B pour compiler quand même`);
            return;
          }
        }

        if (!auto) options.setState("dirty", "compilation…");
        startChip();
        let response: LatexCompileResponse;
        try {
          runningSource = options.getText();
          response = await options.requestCompile(force);
          if (disposed) return;
        } catch {
          if (disposed) return;
          options.renderLog(analyzeCompileResponse({ok: false, error: "Serveur galerie injoignable"}));
          setChip("err", "serveur galerie injoignable");
          if (!auto && !options.isDirty()) options.setState("err", "compilation : serveur injoignable");
          return;
        }

        const duration = ((now() - startedAt) / 1000).toFixed(1).replace(".", ",");
        const log = analyzeCompileResponse(response);
        options.renderLog(log);
        if (!response.ok) {
          // La pastille de la barre d'état porte déjà le résultat, en plus
          // précis (nombre d'erreurs et d'avertissements). Le répéter dans la barre
          // du haut ne disait rien de neuf et occupait la place réservée à
          // l'état du DOCUMENT — sauvegarde, rechargement, baseline.
          const stale = Boolean(response.stale);
          options.onStale?.(stale ? response : null);
          setChip("err", (response.reason === "toolchain-missing"
            ? "LaTeX non installé — Réglages → Environnement"
            : response.reason === "toolchain-download-failed"
              ? "téléchargement de tectonic impossible — voir la console"
              : log.errors
              ? `${log.errors} ${log.errors > 1 ? "erreurs" : "erreur"}${log.warnings ? ` · ${log.warnings} avertissement${log.warnings > 1 ? "s" : ""}` : ""}`
              : "échec — voir la console") + (stale ? " · dernier PDF valide" : ""));
          // Rendre la barre du haut à l'état du document : sans ça elle
          // resterait figée sur « compiling… ».
          if (!auto && !options.isDirty()) options.setState("ok", "saved");
          return;
        }

        options.onStale?.(null);
        const clock = clockLabel();
        setChip("ok", `compilé en ${duration} s · ${clock}`);
        if (!auto && !options.isDirty()) options.setState("ok", "saved");
        options.onCompiled(response);
  };
  return {
    compile(auto = false, force = false): Promise<void> {
      if (disposed) return Promise.resolve();
      if (inFlight) {
        // Repeated manual clicks join the same work. A saved edit or an auto
        // refresh during compilation queues one latest pass, never loses it.
        if (auto || force || options.getText() !== runningSource) {
          pending = {auto: pending ? pending.auto && auto : auto, force: Boolean(pending?.force || force)};
        }
        return inFlight;
      }
      runningSource = options.getText();
      inFlight = (async () => {
        let request: {auto: boolean; force: boolean} | null = {auto, force};
        while (request && !disposed) {
          pending = null;
          await run(request.auto, request.force);
          request = pending;
        }
      })().finally(() => {inFlight = null;});
      return inFlight;
    },
    dispose(): void {
      disposed = true; pending = null; stopTick();
    },
  };
}

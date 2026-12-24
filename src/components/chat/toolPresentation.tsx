// Présentation des outils du chat (plan 015, slice 4) — déplacée verbatim
// depuis Chat.tsx : résumé de grappes d'outils, ligne de sortie d'outil,
// icônes de type de fichier. Aucune logique modifiée.
import { memo, useContext, useMemo, useState, type ReactNode } from "react";
import {
  BanIcon, BookOpenIcon, BoxIcon, ChartColumnIcon, CheckIcon, ChevronRightIcon, FolderIcon,
  GlobeIcon, GraduationCapIcon, ImagesIcon, LayersIcon, Link2Icon, LightbulbIcon, ListChecksIcon, NetworkIcon,
  PencilIcon, SearchIcon, ShieldCheckIcon, ShrinkIcon, SquareIcon, SquareTerminalIcon, type LucideIcon,
} from "lucide-react";
import { thoughtPreview } from "../../lib/chat/thoughtPreview";
import type { ChatTurnViewModel } from "../../lib/chat/turnViewModel";
import { AgentEvent } from "../../lib/ws";
import { fmtToolDur } from "../../lib/duration";
import { compactNumber } from "../../lib/formatNumber";
import { eventLabel, t } from "../../lib/i18n";
import type { PluginCatalogEntry } from "../../lib/plugins";
import { highlightCode } from "./md";
import { CopyButton, RowButton } from "../ui";
import { cx } from "../ui/internal";
import { FileGlyph } from "../fileGlyphs";
import { useOutputPlace } from "./outputPlace";
import {
  COMPLETED_STATUS, lastOutputLine, normalizedStatus, setbackReason, ToolVerdictsContext, toolOutcome, toolSetback,
  type ToolOutcome, type ToolSetback, type ToolVerdicts,
} from "./toolVerdicts";

export type ToolCat =
  | "search" | "read" | "list" | "edit" | "command" | "web" | "todo"
  | "permission" | "image" | "visualization" | "integration" | "skill"
  | "agent" | "compaction" | "interrupted" | "thinking" | "tool" | "mixed";

export type ActivityIcon = {
  cat: ToolCat;
  imageUrl?: string | null;
  label?: string;
};

type ToolAction = Extract<AgentEvent, { kind: "tool" | "tool_update" }>;
type ToolUpdate = Extract<AgentEvent, { kind: "tool_update" }>;
type SummaryPartKind =
  | "integrations" | "loaded-tools" | "file-changes" | "exploration"
  | "visualization" | "commands" | "web-search" | "images" | "agents"
  | "todo" | "permissions" | "compaction" | "thinking" | "tools";

type SemanticToolActivity = {
  action: ToolAction;
  kind: ToolCat;
  target: string;
  /** Chemin du fichier que vise l'appel ; vide s'il n'en vise pas. */
  path: string;
  /** Une recherche vise un texte, ou un endroit ; une commande brute, aucun des deux. */
  aim?: "text" | "place";
  sourceKey: string | null;
  interrupted: boolean;
};

export type ToolActivitySummary = {
  label: string;
  /** Bilan court d'un groupe : « 2 intégrations, 3 lectures, 1 commande ». */
  shortLabel: string;
  icon?: ActivityIcon;
  actionCount: number;
  parts: { kind: SummaryPartKind; count: number }[];
  /** La seule action à dire, quand il n'y en a qu'une : elle garde sa phrase. */
  single?: ToolAction;
};

const SEARCH_CMD = /^\s*!?\s*#?\s*(rg|grep|egrep|fgrep|ag|ack|find|fd|glob)\b/;
const LIST_CMD = /^\s*!?\s*#?\s*(ls|tree)\b/;
const READ_CMD = /^\s*!?\s*(cat|bat|head|tail|less|more|sed -n)\b/;
const VISUALIZATION_CMD = /\b(matplotlib|pyplot|plotly|ggplot|vega|chart|render[_-]?(?:plot|figure)|savefig|\.plot\s*\()\b/iu;
const INTERRUPTED_STATUS = /^(interrupted|cancelled|canceled|declined|denied|stopped)$/i;
const SUMMARY_ORDER: SummaryPartKind[] = [
  "integrations", "loaded-tools", "file-changes", "exploration", "visualization",
  "commands", "web-search", "images", "agents", "todo", "permissions", "compaction", "tools",
];

/** Seules les réussites connues se replient pendant le travail. Les outils
 * autonomes (agents, images) gardent leur surface dédiée. */
export function turnToolActivity(turn: ChatTurnViewModel) {
  const routed = turn.actionGroups.flatMap(group => group.actions).filter(action => {
    const category = toolCategory(action.name, "detail" in action ? action.detail : undefined);
    return category !== "image" && category !== "permission" &&
      !(action.kind === "tool_update" && action.agentActivity != null);
  });
  const actions = distinctToolActions(routed);
  const last = actions[actions.length - 1];
  const completed = actions.filter(action => action !== last &&
    action.kind === "tool_update" && toolOutcome(action) === "done");
  const history = new Set(completed);
  return { routed, completed, current: actions.filter(action => !history.has(action)) };
}

export function completedTurnActions(turn: ChatTurnViewModel): ToolAction[] {
  return turnToolActivity(turn).completed;
}

/** Taille d'une sortie. `lines` et `chars` : ceux de la sortie entière, quand
 * le serveur n'en a envoyé que les deux bouts. */
export function toolOutputSummary(
  output: string, lines = output.trim().split("\n").length, chars = output.trim().length,
) {
  if (!output.trim()) return "";
  const size = t("tools.size-chars", { n: compactNumber(chars) });
  return lines > 1 ? t("tools.size-lines", { n: lines, size }) : size;
}

export function toolPayloadText(value: unknown): string {
  if (value == null || value === "") return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** Une lecture ne dit que son fichier, et les lignes lues s'il ne l'est pas en
 * entier : « scripts/trace.py:40-79 ». Vide si l'appel dit autre chose. */
function readPlace(input: Record<string, unknown>): string {
  const path = toolInputPath(input);
  const { offset, limit, ...rest } = input;
  if (!path || Object.values(rest).some((value) => value != null && !["", path].includes(String(value).trim()))) return "";
  const from = Number(offset) || 1;
  const count = Number(limit) || 0;
  if (!count) return offset == null ? path : `${path}:${from}`;
  return `${path}:${from}-${from + count - 1}`;
}

// vue colorée de l'input d'un outil : la commande bash telle quelle (pas le
// blob JSON), une lecture par son fichier, le contenu d'un fichier écrit coloré selon son extension, sinon
// le JSON indenté — la coloration passe par highlightCode (cache LRU partagé).
export function toolInputView(value: unknown): { lang: string; text: string } | null {
  if (value == null || value === "") return null;
  if (typeof value === "string") return { lang: "", text: value };
  const o = value as Record<string, unknown>;
  if (typeof o.command === "string" && o.command.trim()) return { lang: "bash", text: clipInput(o.command) };
  const place = readPlace(o);
  if (place) return { lang: "", text: place };
  const written = o.file_path ?? o.filePath;
  if (typeof written === "string" && typeof o.content === "string") {
    return { lang: written.split(".").pop() ?? "", text: clipInput(o.content) };
  }
  return { lang: "json", text: clipInput(toolPayloadText(value)) };
}

/** Ce qu'un terminal montrerait de cette sortie : sans séquences ANSI (couleur,
 * curseur, titre de fenêtre, hyperlien), et une ligne réécrite par des retours
 * chariot (barre de progression) réduite à son dernier état. */
export function stripAnsi(text: string | null | undefined): string {
  const plain = (text ?? "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, "")
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  if (!plain.includes("\r")) return plain;
  return plain.split("\n").map((line) => {
    let end = line.length;
    while (end > 0 && line[end - 1] === "\r") end -= 1;
    return line.slice(line.lastIndexOf("\r", end - 1) + 1, end);
  }).join("\n");
}

const countLines = (text: string) => text.split("\n").length - (text.endsWith("\n") || !text ? 1 : 0);

/** Début et fin d'un long texte, coupés entre deux lignes. Une ligne sans fin
 * se coupe en son milieu, jamais au milieu d'un caractère. `lines` : nombre de
 * lignes du texte entier, quand le serveur en a déjà retiré. */
function clip(raw: string, head: number, tail: number, lines = countLines(raw)): string {
  const from = raw.length - tail;
  const headBreak = raw.slice(head, Math.min(2 * head, from)).indexOf("\n");
  let headEnd = head + Math.max(headBreak, 0);
  if (headBreak === -1 && /[\uD800-\uDBFF]/.test(raw[headEnd - 1])) headEnd -= 1;
  const tailBreak = raw.slice(from, from + tail / 2).indexOf("\n");
  let tailStart = from + tailBreak + 1;
  if (tailBreak === -1 && /[\uDC00-\uDFFF]/.test(raw[tailStart])) tailStart += 1;
  const start = raw.slice(0, headEnd);
  const end = raw.slice(tailStart);
  const hidden = lines - countLines(start) - countLines(end);
  return `${start}\n${hidden > 1 ? t("chat.output-omitted", { n: hidden }) : "…"}\n${end}`;
}

/** Sortie montrée dans une rangée ouverte : le début dit ce qui a été lancé, la
 * fin porte le bilan ou l'erreur. */
export function truncateToolOutput(raw: string, lines?: number): string {
  return raw.length <= 6000 ? raw : clip(raw, 1500, 4500, lines);
}

/** Entrée montrée dans une rangée ouverte. Le serveur la borne ; un ancien
 * historique peut porter un diff de plusieurs mégaoctets. */
const clipInput = (text: string) => (text.length <= 20_000 ? text : clip(text, 14_000, 4_000));

function isJsonText(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Phrase que l'agent a écrite pour décrire sa commande (`description` de
 * l'outil Bash de Claude : « Vérifie la largeur des figures »). Elle titre la
 * rangée ; la commande complète reste dans le détail déplié. Codex n'en
 * fournit pas : chaîne vide, la rangée garde la commande. */
function toolPhrase(action: ToolAction): string {
  if (action.kind !== "tool_update" || !shellTool(action.name)) return "";
  const input = action.input as Record<string, unknown> | null | undefined;
  const raw = input && typeof input === "object" ? input.description : null;
  return typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
}

const SETBACK_TITLE: Record<ToolSetback, Parameters<typeof t>[0]> = {
  soft: "tools.setback.soft-title", declined: "tools.setback.declined-title",
  stopped: "tools.setback.stopped-title", blocking: "chat.action-failed",
  background: "tools.setback.background-title", unknown: "tools.setback.unknown-title",
};

/** État d'une rangée, dans sa colonne : anneau qui tourne pendant
 * l'exécution, coche neutre une fois faite. Plus aucune croix : un échec qui
 * arrête le travail est un point rouge, un raté que l'agent a rattrapé un
 * petit anneau gris (creux : le point plein dit déjà « non lu » ailleurs). */
export function ToolStateGlyph({ outcome }: { outcome: ToolOutcome | "setback" | "none" }) {
  if (outcome === "running") {
    // anneau de progression : dessin propre à l'app, hors famille d'icônes
    return (
      <svg className="tool-run-ring" width={12} height={12} viewBox="0 0 16 16" fill="none" stroke="currentColor"
        strokeWidth={1.4} strokeLinecap="round" aria-hidden="true">
        <circle cx="8" cy="8" r="5.5" opacity=".28" /><path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5" />
      </svg>
    );
  }
  if (outcome === "done") return <CheckIcon className="tool-status-icon" size={12} />;
  if (outcome === "failed") return <span className="tool-state-dot" />;
  if (outcome === "setback") return <span className="tool-state-ring" />;
  return null;
}
/** Bouclier d'une action que l'utilisateur a autorisée : le reçu d'autorisation
 * n'a plus sa ligne, il vit dans la colonne d'état de l'action. */
const AuthorizedGlyph = () => <ShieldCheckIcon className="tool-status-icon" size={12} />;

const baseName = (path: string) => path.split(/[/\\]/u).pop() || path;

/** Chemin du fichier que vise un appel ; vide s'il n'en vise pas. */
export function toolInputPath(input: unknown): string {
  if (input == null || typeof input !== "object") return "";
  const o = input as Record<string, unknown>;
  for (const key of ["path", "file_path", "filePath", "notebook_path"]) {
    const value = typeof o[key] === "string" ? (o[key] as string).trim() : "";
    if (value) return value;
  }
  return "";
}

/** Le même fichier, que son chemin soit entier ou relatif au projet. */
export const sameFile = (a: string, b: string) => a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);

/** Nom du fichier que vise un appel, sans son chemin. */
const toolInputFile = (input: unknown) => baseName(toolInputPath(input));

/** Nom porté par l'input d'un appel : le fichier, le motif, ou la première
 * ligne de la commande. Sert à nommer une rangée dont le libellé sémantique
 * reste générique (« Commande exécutée ») — `semanticActivity` reste la source
 * du libellé, ce n'en est que le complément nominal. */
export function toolInputName(input: unknown): string {
  if (input == null || typeof input !== "object") return "";
  const o = input as Record<string, unknown>;
  const text = (key: string) => (typeof o[key] === "string" ? (o[key] as string).trim() : "");
  const file = toolInputFile(input);
  if (file) return file;
  for (const key of ["pattern", "glob"]) {
    const value = text(key);
    if (value) return value;
  }
  const command = text("command").split("\n")[0]?.trim() ?? "";
  if (command) return command.length > 60 ? `${command.slice(0, 59)}…` : command;
  return "";
}

/** Ce que dit la ligne d'un appel, qu'elle soit la sienne ou celle d'une étape
 * qui n'a que lui : le libellé sémantique d'abord, complété par le NOM que
 * porte l'input quand ce libellé reste générique (« Commande exécutée »). La
 * phrase rédigée par l'agent, quand il y en a une, remplace les deux. Tant que
 * l'appel tourne, rien n'est « exécuté » : les mots de la ligne vivante. */
export function toolHead(event: ToolUpdate, verdicts: ToolVerdicts) {
  const outcome = toolOutcome(event);
  // Un appel qui n'a pas abouti n'est une alerte que s'il a arrêté le
  // travail : sinon la rangée se grise et dit pourquoi, sans rouge.
  const setback = toolSetback(event, verdicts);
  const blocking = setback === "blocking";
  const phrase = toolPhrase(event);
  // Un appel qui n'a pas abouti sur un fichier ne dit pas « consulté » ou
  // « modifié » : le nom du fichier seul, puis la raison.
  const missedFile = setback && !phrase ? toolInputFile(event.input) : "";
  const [now] = outcome === "running" && !setback ? tickerRows([event]) : [];
  const label = phrase || missedFile || (now ? now.pre?.trim() || now.label : summarizeActivity([event]).label);
  const name = phrase || missedFile ? "" : now ? now.code ?? "" : toolInputName(event.input);
  // La réussite est l'état normal et ne se signale pas : seul parle l'accord
  // que l'utilisateur a donné pour cet appel.
  const allowed = outcome === "done" ? verdicts.allowed?.get(event.id) : undefined;
  return {
    outcome, setback, blocking, label,
    target: name && !label.toLowerCase().includes(name.toLowerCase()) ? name : "",
    why: setback && !blocking ? setbackReason(event, setback) : "",
    shield: allowed && t(allowed === "command" ? "interaction.cmd-allowed" : "interaction.req-allowed"),
  };
}

type ToolHead = ReturnType<typeof toolHead>;

export function ToolHeadLabel({ head }: { head: ToolHead }) {
  return (
    <>
      {head.label}
      {head.target ? <span className="tool-output-target">{head.target}</span> : null}
      {head.why ? <span className="tool-output-why">{head.why}</span> : null}
    </>
  );
}

/** Un échec bloquant montre son code de sortie, plus parlant que sa durée. Sous
 * une seconde, il n'y a rien à dire. */
export function toolHeadTime(event: ToolUpdate, blocking: boolean): string | null {
  if (blocking && event.exitCode != null && event.exitCode !== 0) return `exit ${event.exitCode}`;
  return event.durationMs != null && event.durationMs >= 1000 ? fmtToolDur(event.durationMs) : null;
}

/** Signe d'état : seuls parlent le travail en cours, l'autorisation donnée et une
 * décision de l'utilisateur (refus, arrêt). L'échec qui arrête le travail prend
 * la place de l'icône ; il ne se dit pas deux fois. */
export function toolHeadState({ outcome, setback, shield }: ToolHead): { node: ReactNode; title?: string } {
  const title = setback ? t(SETBACK_TITLE[setback]) : shield;
  if (shield) return { node: <AuthorizedGlyph />, title };
  if (setback === "declined") return { node: <BanIcon className="tool-status-icon" size={12} />, title };
  if (setback === "stopped") return { node: <SquareIcon className="tool-status-icon" size={12} />, title };
  return { node: setback || outcome === "done" ? null : <ToolStateGlyph outcome={outcome} />, title };
}

const Highlighted = ({ text, lang }: { text: string; lang: string }) => (
  <code className="hljs" dangerouslySetInnerHTML={{ __html: highlightCode(text, lang) }} />
);

export const ToolOutputLine = memo(function ToolOutputLine(
  { event, expanded, onExpandedChange, compact = false, bare = false, preview }: {
    event: ToolUpdate;
    /** Son nom vient d'être cliqué juste au-dessus : le détail seul, ouvert. */
    bare?: boolean;
    expanded?: boolean;
    onExpandedChange?: (open: boolean) => void;
    compact?: boolean;
    /** Optional deliverable (for example an image) revealed with tool detail. */
    preview?: ReactNode;
  },
) {
  // event est réutilisé tel quel par le réducteur tant que l'outil n'émet
  // rien : memo + useMemo évitent stripAnsi (regex sur ≤64 Ko) et JSON.parse
  // à chaque frame de streaming
  const cleanOutput = useMemo(() => stripAnsi(event.output), [event.output]);
  const output = useMemo(() => truncateToolOutput(cleanOutput, event.outputLines), [cleanOutput, event.outputLines]);
  const inputView = toolInputView(event.input);
  const head = toolHead(event, useContext(ToolVerdictsContext));
  const { outcome, setback, blocking, why, shield } = head;
  const icon = activityIconForAction(event, [], true);
  // Sans entrée ni sortie, il n'y a rien à montrer à la place de la rangée.
  const headless = bare && Boolean(inputView || cleanOutput.trim() || preview);
  const [localOpen, setLocalOpen] = useState((blocking && !compact) || headless);
  const open = headless || (expanded ?? localOpen);
  const turnId = event.meta && "turnId" in event.meta ? event.meta.turnId : "";
  const outputPlace = useOutputPlace(`${turnId}:${event.id}`, outcome === "running", open ? output : "");
  const setOpen = (next: boolean) => { setLocalOpen(next); onExpandedChange?.(next); };
  const summary = event.detail || toolOutputSummary(cleanOutput, event.outputLines, event.outputLength) || (inputView ? t("tools.payload-input") : "");
  const trimmedOutput = output.trim();
  // Requêtes d'une recherche web (Rust web_search_update → input.queries) :
  // une seule requête tient déjà dans le résumé de la ligne, donc pas de pilule.
  const queries = Array.isArray((event.input as { queries?: unknown } | undefined)?.queries)
    ? ((event.input as { queries: unknown[] }).queries.filter(
        (q): q is string => typeof q === "string" && q.trim() !== "",
      ))
    : [];
  const isJsonOutput = useMemo(
    () => cleanOutput.length <= 6000
      && (trimmedOutput.startsWith("{") || trimmedOutput.startsWith("["))
      && isJsonText(trimmedOutput),
    [cleanOutput.length, trimmedOutput],
  );
  const state = toolHeadState(head);
  const blockingLine = blocking && compact ? lastOutputLine(cleanOutput) : "";
  return (
    <div className={`tool-output ${open ? "open" : "collapsed"} ${blocking ? "failed" : ""} ${setback && !blocking ? "is-soft" : ""} ${outcome === "done" ? "is-done" : ""}${compact ? " is-compact" : ""}`}>
      {headless ? null : <RowButton className="tool-output-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        {compact && blocking ? (
          <span className="tool-output-icon" title={state.title} aria-label={state.title}><ToolStateGlyph outcome="failed" /></span>
        ) : (
          <span className="tool-output-icon" data-activity-icon={icon.cat}><ToolGlyph icon={icon} /></span>
        )}
        <span className="tool-output-name">
          {compact ? <ToolHeadLabel head={head} /> : eventLabel(event.name)}
          {!compact && event.source ? <span className="tool-source">{event.source}</span> : null}
        </span>
        {/* Rangée compacte : icône · nom · durée · état · chevron, tout collé au
            nom (actionRows.css). */}
        {compact ? (
          <>
            <span className="tool-duration">{toolHeadTime(event, blocking)}</span>
            <span className="tool-status" title={state.title} aria-label={state.node ? state.title : undefined}>{state.node}</span>
            <Tick open={open} />
          </>
        ) : null}
        {!compact && summary && <span className="tool-output-summary">{summary}</span>}
        {!compact && blocking && event.exitCode != null && event.exitCode !== 0 && (
          <span className="tool-exit">exit {event.exitCode}</span>
        )}
        {!compact && event.durationMs != null && event.durationMs > 0 && (
          <span className="tool-duration">{fmtToolDur(event.durationMs)}</span>
        )}
        {/* La COULEUR est réservée à l'échec (système de design) : une action
            réussie n'a qu'une coche neutre, sans le mot d'état brut du provider. */}
        {!compact && event.status && (
          <span className="tool-status" title={shield} aria-label={shield}>
            {shield ? <AuthorizedGlyph /> : outcome === "done" && <CheckIcon className="tool-status-icon" aria-hidden="true" />}
            {blocking ? t("chat.action-failed") : why}
          </span>
        )}
      </RowButton>}
      {blockingLine && !open ? <div className="tool-output-reason">{blockingLine}</div> : null}
      {queries.length > 1 && (!compact || open) && (
        <div className="tool-query-chips" data-testid="tool-query-chips">
          {queries.map((q, i) => (
            <span className="tool-query-chip" key={`${i}-${q}`} title={q}>{q}</span>
          ))}
        </div>
      )}
      {open && (inputView || trimmedOutput || preview) && (
        <div className="tool-output-body">
          {preview ? <div className="tool-output-preview">{preview}</div> : null}
          {(inputView || trimmedOutput) && (
            <div className="tool-sheet">
              {inputView && (
                <pre className={cx("tool-sheet-in", inputView.lang === "bash" && "is-command")} role="group" aria-label={t("tools.payload-input")}>
                  {inputView.lang && inputView.lang !== "bash" ? <Highlighted text={inputView.text} lang={inputView.lang} /> : inputView.text}
                </pre>
              )}
              {trimmedOutput && (
                <pre role="group" aria-label={t("tools.payload-output")} {...outputPlace}>
                  {isJsonOutput ? <Highlighted text={output} lang="json" /> : output}
                </pre>
              )}
              <CopyButton className="tool-sheet-copy" text={trimmedOutput ? cleanOutput : inputView?.text ?? ""}
                label={t(trimmedOutput ? "tools.copy-output" : "tools.copy-input")} />
            </div>
          )}
        </div>
      )}
    </div>
  );
});

// Glyphe monochrome partagé (lot 3) : plus de logos Material en couleur.
export function FileTypeIcon({ ext }: { ext: string }) {
  return (
    <span className="fglyph">
      <FileGlyph name={ext} size={14} />
    </span>
  );
}

export function isSummarizableTool(e: AgentEvent): e is Extract<AgentEvent, { kind: "tool" | "tool_update" }> {
  if (e.kind === "tool_update") return true;
  if (e.kind !== "tool") return false;
  return e.name === "__compacted" || e.name === "__thinking-step"
    || e.name.startsWith("__edits:") || !e.name.startsWith("__");
}

/** Sémantique « recherche/consultation web », tous providers confondus.
 * Source unique : la catégorie `web` de toolCategory ET la carte Sources s'y
 * réfèrent — pas deux listes de noms qui divergent. */
export function isWebSearchName(name: string): boolean {
  const n = name.toLowerCase();
  return n === "webfetch" || n === "fetch" || n === "websearch" || n.includes("web_search")
    || n.includes("web-search") || n.includes("browser") || n.includes("recherche web");
}

// catégorise un outil tous providers confondus (Claude: Bash/Read/Edit/Grep ;
// Codex: Bash/apply_patch ; anciens chats Grok : Execute/read_file/permission…)
export function toolCategory(name: string, detail?: string): ToolCat {
  if (name.startsWith("__edits:")) return "edit";
  // Titre de résumé de raisonnement (étape façon Codex) : ligne d'étape du
  // ticker, jamais résumée — voir partKind et SUMMARY_ORDER.
  if (name === "__thinking-step") return "thinking";
  const n = name.toLowerCase();
  const d = shellCommand(detail ?? "");
  if (n === "__compacted" || n.includes("context_compact") || n.includes("context-compaction")) return "compaction";
  if (n.startsWith("permission") || n.includes("approval") || n.includes("request_user_input") || n.includes("elicitation")) return "permission";
  if (n === "task" || n === "agent" || n.startsWith("agent:") || n.includes("spawn_agent") || n.includes("subagent") || n.includes("multi_agent") || n.includes("multi-agent")) return "agent";
  if (n.includes("image_generation") || n.includes("image-generation") || n.includes("generate_image") || n.includes("generate-image")) return "visualization";
  if (n.includes("view_image") || n.includes("image_view") || n.includes("open_image") || n === "image" || n.startsWith("image ")) return "image";
  if (isWebSearchName(name)) return "web";
  // exécution shell (Bash, Execute, run_terminal…) : affiner via la commande
  if (n === "bash" || n === "execute" || n.includes("shell") || n.includes("terminal") || n.includes("command")) {
    if (LIST_CMD.test(d)) return "list";
    if (SEARCH_CMD.test(d)) return "search";
    if (READ_CMD.test(d)) return "read";
    if (VISUALIZATION_CMD.test(d)) return "visualization";
    return "command";
  }
  // avant les écritures : « TodoWrite » n'écrit aucun fichier
  if (n.includes("todo") || n === "taskcreate" || n === "taskupdate") return "todo";
  if (n.includes("read") || n === "cat" || n.includes("open_file")) return "read";
  if (n.includes("list_dir") || n.includes("list_files") || n === "ls" || n === "tree") return "list";
  if (n.includes("edit") || n.includes("write") || n.includes("create_file") ||
      n.includes("str_replace") || n.includes("patch")) return "edit";
  if (n.includes("search") || n.includes("grep") || n.includes("glob") ||
      n.includes("codebase") || n.includes("find")) return "search";
  if (n.includes("visual") || n.includes("chart") || n.includes("plot") || n.includes("figure")) return "visualization";
  if (n.includes("plan")) return "todo";
  return "tool";
}

/** Chemins structurés récents + ancien format `image /path`, pour que les
 * conversations déjà enregistrées gagnent aussi leur miniature. */
export function imagePathsForActions(actions: ToolAction[]): string[] {
  const paths = actions.flatMap((action) => {
    const generated = action.kind === "tool_update" && isImageGenerationName(action.name);
    // Seuls les outils d'IMAGE fournissent des chemins à prévisualiser : un
    // `input.path` est porté par n'importe quelle lecture (Read methods_en.tex
    // → vignette cassée, vécu 2026-08-21). Le nom de l'outil fait foi.
    if (action.kind === "tool_update" && (toolCategory(action.name, action.detail) === "image" || generated)
      && action.input && typeof action.input === "object") {
      const input = action.input as Record<string, unknown>;
      const listed = Array.isArray(input.paths)
        ? input.paths
            .filter((value) => generated ? localImagePath(value) : previewImageReference(value))
            .map((value) => String(value).trim())
        : [];
      const single = (generated ? localImagePath(input.path) : previewImageReference(input.path))
        ? [String(input.path).trim()]
        : [];
      if (listed.length || single.length) return [...listed, ...single];
    }
    // Compatibility with native events produced before `input.paths` was
    // added. `output` is considered only for image_generation and only when it
    // resembles an image reference, so its missing-artifact error cannot be
    // sent to the local image reader.
    if (action.kind === "tool_update" && isImageGenerationName(action.name)
      && imageReference(action.output)) return [action.output.trim()];
    if (action.kind === "tool" && action.name.toLowerCase().startsWith("image ")) {
      const legacyPath = action.name.slice("image ".length).trim();
      return localImagePath(legacyPath) ? [legacyPath] : [];
    }
    return [];
  });
  return [...new Set(paths.filter(Boolean))];
}

function isImageGenerationName(name: string): boolean {
  const normalized = name.toLowerCase();
  return normalized.includes("image_generation") || normalized.includes("image-generation")
    || normalized.includes("generate_image") || normalized.includes("generate-image");
}

function imageReference(value: unknown): value is string {
  if (!localImagePath(value)) return false;
  const normalized = value.trim().toLowerCase();
  return /\.(?:png|jpe?g|gif|webp|svg)(?:[?#]|$)/iu.test(normalized);
}

/** The native Codex image item returns `savedPath` as an absolute path. Keep
 * preview inputs in that durable form: `file:`/`blob:` URLs cannot be handed
 * to the Tauri local reader and blob URLs disappear after a reload. */
function localImagePath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const path = value.trim();
  return path.length > 0
    && !/[\u0000-\u001f]/u.test(path)
    && /^(?:\/|[A-Za-z]:[\\/])/u.test(path);
}

/** Existing `view_image` events may carry an embedded data URL. It is already
 * journal-safe; generated native artifacts stay restricted to local paths. */
function previewImageReference(value: unknown): value is string {
  if (localImagePath(value)) return true;
  return typeof value === "string" && /^data:image\//iu.test(value.trim());
}

function shellCommand(value: string): string {
  const command = value.trim();
  const wrapped = /^(?:\/\S+\/)?(?:zsh|bash|sh)\s+-[a-z]*c\s+(["'])([\s\S]*)\1$/iu.exec(command);
  return (wrapped?.[2] ?? command).trim();
}

/** Clause significative d'une commande shell, pour la LIGNE de statut (la
 * commande complète vit dans le dépliage). Trois réductions : couper à la
 * première frontière de premier niveau (`;`, `&&`, `||` — hors quotes et
 * parenthèses), déballer une assignation `x=$(…)`, retirer les redirections
 * de plomberie (`2>/dev/null`, `>f`, `2>&1`, `<f`). Retombe sur la commande
 * entière si la réduction vide tout. */
function significantCommand(raw: string): string {
  const command = shellCommand(raw);
  let depth = 0;
  let quote: string | null = null;
  let end = command.length;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote && command[i - 1] !== "\\") quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === "(") { depth += 1; continue; }
    if (c === ")") { depth = Math.max(0, depth - 1); continue; }
    if (depth === 0 && (c === ";"
      || (c === "&" && command[i + 1] === "&")
      || (c === "|" && command[i + 1] === "|"))) { end = i; break; }
  }
  let clause = command.slice(0, end).trim();
  const assign = /^[A-Za-z_][A-Za-z0-9_]*=\$\(([\s\S]*)\)$/u.exec(clause);
  if (assign) clause = assign[1].trim();
  const tokens = clause.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/gu) ?? [];
  const kept = tokens.filter((token) => !/^(?:\d*&?>{1,2}(?:&\d+|\S*)|<\S+)$/u.test(token));
  const reduced = kept.join(" ").trim();
  return reduced || command;
}

function shellTool(name: string): boolean {
  if (name.startsWith("__edits:")) return false; // le nom porte un chemin (« terminal.ts »)
  const normalized = name.toLowerCase();
  return normalized === "bash" || normalized === "execute" || normalized.includes("shell") ||
    normalized.includes("terminal") || normalized.includes("command");
}

function actionTarget(action: ToolAction): string {
  if (action.name.startsWith("__edits:")) return action.name.slice("__edits:".length);
  if (action.kind !== "tool_update" || action.input == null || typeof action.input !== "object") {
    return "detail" in action && action.detail?.trim() ? action.detail.trim() : "";
  }
  const input = action.input as Record<string, unknown>;
  // Le détail des adapters peut être tronqué à 64 caractères. Pour une action
  // shell, la commande complète est la source fiable de la catégorie et de la
  // cible (« Reading PromptInput.tsx » plutôt que « Running /bin/zsh… »).
  if (shellTool(action.name) && typeof input.command === "string" && input.command.trim()) {
    return shellCommand(input.command);
  }
  // Noyau Python : le but de la cellule dit mieux que son code ce qui tourne.
  if (/atelier_python$/.test(action.name) && input.purpose) return String(input.purpose);
  if (action.detail?.trim()) return action.detail.trim();
  for (const key of ["file_path", "filePath", "path", "query", "pattern", "command", "url"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function conciseActionTarget(name: string, target: string, kind: ToolCat): string {
  // Pendant comme après : un fichier se nomme par son nom, jamais par un
  // chemin coupé en tête (« Lit …e/Documents/projet/scripts/trace.py »).
  if (!shellTool(name)) {
    if ((kind !== "read" && kind !== "edit") || target.includes("\n")) return target;
    return baseName(target);
  }
  const command = shellCommand(target);
  if (kind === "command") return significantCommand(target);
  if (kind !== "read" && kind !== "list") return command;
  const firstClause = command.split(/\s*(?:;|&&|\|\|)\s*/u, 1)[0] ?? command;
  const words = (text: string) => (text.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/gu) ?? [])
    .map((word) => word.replace(/^["']|["']$/gu, "")).filter((word) => !word.startsWith("-"));
  const path = words(firstClause).reverse().find((word) => /(?:[/\\]|\.[a-z0-9]{1,8}$)/iu.test(word));
  if (path) {
    const segments = path.split(/[/\\]/u);
    return segments[segments.length - 1] ?? path;
  }
  // Un nom sans barre ni extension (`ls -la these | head`) ; `ls`, `ls .` et
  // `tree -L 2` n'en ont pas.
  const last = words(firstClause.split("|", 1)[0]).pop() ?? "";
  return /^(?:\.*|\d+|ls|tree)$/iu.test(last) ? "" : last;
}

function actionIdentity(action: ToolAction, index: number): string {
  const meta = action.meta && "turnId" in action.meta ? action.meta : null;
  const itemId = meta?.itemId ?? (action.kind === "tool_update" ? action.id : null);
  return itemId ? `${meta?.turnId ?? "legacy"}:${itemId}` : `event:${index}`;
}

function structuredCommandActivity(action: ToolAction): { kind: "read" | "search" | "list"; target: string; aim: "text" | "place" } | null {
  if (action.kind !== "tool_update" || action.input == null || typeof action.input !== "object") return null;
  const input = action.input as Record<string, unknown>;
  if (!Array.isArray(input.commandActions)) return null;
  const actions = input.commandActions.filter((value): value is Record<string, unknown> => (
    value != null && typeof value === "object"
  ));
  // Codex fournit une analyse structurée de chaque commande. Une commande
  // composée (`pwd && sed ...`) reste une lecture si l'une de ses actions lit
  // réellement un fichier; inutile de réinterpréter le shell avec des regex.
  const picked = actions.find((entry) => entry.type === "read")
    ?? actions.find((entry) => entry.type === "search")
    ?? actions.find((entry) => entry.type === "listFiles");
  if (!picked) return null;
  const kind = picked.type === "read" ? "read" : picked.type === "search" ? "search" : "list";
  const target = [picked.name, picked.path, picked.query, picked.command]
    .find((value): value is string => typeof value === "string" && value.trim().length > 0) ?? "";
  return { kind, target, aim: target === picked.query ? "text" : "place" };
}

/** Dernier état de chaque appel, dans l'ordre de première apparition. */
export function distinctToolActions(actions: ToolAction[]): ToolAction[] {
  const byIdentity = new Map<string, ToolAction>();
  actions.forEach((action, index) => byIdentity.set(actionIdentity(action, index), action));
  return [...byIdentity.values()];
}

function normalizeKey(value: string) {
  return value.trim().toLowerCase().split(/[^a-z0-9]+/g).filter(Boolean).join("-");
}

function searchAim(name: string, kind: ToolCat, target: string): SemanticToolActivity["aim"] {
  if (kind === "web") return /^(?:https?:\/\/|www\.|\S+\.\S+$)/iu.test(target) ? "place" : "text";
  if (shellTool(name)) return undefined;
  // « search » : la commande d'un sous-agent, réduite à l'endroit où il cherche.
  return name === "search" ? "place" : "text";
}

function semanticActivity(action: ToolAction): SemanticToolActivity {
  const structuredCommand = structuredCommandActivity(action);
  const rawTarget = structuredCommand?.target || actionTarget(action);
  const name = action.name.toLowerCase();
  const source = action.kind === "tool_update" ? action.source?.toLowerCase() ?? "" : "";
  const status = action.kind === "tool_update" ? normalizedStatus(action.status) : "";
  let kind = structuredCommand?.kind ?? toolCategory(action.name, shellCommand(rawTarget));
  const target = conciseActionTarget(action.name, rawTarget, kind);

  // Codex distingue un SKILL.md lu d'une lecture de fichier ordinaire.
  if (kind === "read" && /(?:^|[/\\])skill\.md(?:$|\s)/iu.test(target)) kind = "skill";
  else if (source === "approval") kind = "permission";
  // Claude dit « mcp__serveur__outil », Antigravity « mcp_serveur_outil ».
  // OpenCode ne dit que « serveur_outil » : seul le serveur d'Atelier s'y reconnaît.
  else if (source === "mcp" || /^(?:mcp|atelier-sessions)_/.test(name) || (source === "dynamic" && kind === "tool")) kind = "integration";

  const sourceKey = kind === "integration"
    ? (action.name.split(/[/:]/)[0]?.replace(/^mcp__/, "") || source || null)
    : kind === "skill" ? target : null;
  const path = kind === "read" || kind === "edit"
    ? (action.kind === "tool_update" && toolInputPath(action.input)) || (shellTool(action.name) ? target : rawTarget) : "";
  const aim = structuredCommand?.aim ?? searchAim(action.name, kind, target);
  return { action, kind, target, path, aim, sourceKey, interrupted: INTERRUPTED_STATUS.test(status) };
}

function partKind(kind: ToolCat): SummaryPartKind {
  if (kind === "integration") return "integrations";
  if (kind === "skill") return "loaded-tools";
  if (kind === "edit") return "file-changes";
  if (kind === "read" || kind === "search" || kind === "list") return "exploration";
  if (kind === "visualization") return "visualization";
  if (kind === "command" || kind === "interrupted") return "commands";
  if (kind === "web") return "web-search";
  if (kind === "image") return "images";
  if (kind === "agent") return "agents";
  if (kind === "todo") return "todo";
  if (kind === "permission") return "permissions";
  if (kind === "compaction") return "compaction";
  // Étapes de raisonnement : HORS de SUMMARY_ORDER à dessein — le bloc
  // Réflexion porte déjà ce contenu après le tour, le résumer serait du bruit.
  if (kind === "thinking") return "thinking";
  return "tools";
}

function pluginForActivity(item: SemanticToolActivity, plugins: PluginCatalogEntry[]) {
  if (item.kind !== "integration" && item.kind !== "skill") return null;
  const haystack = normalizeKey([item.sourceKey, item.action.name, item.target].filter(Boolean).join(" "));
  return plugins.find((plugin) => {
    const candidates = [plugin.id, plugin.name, plugin.displayName].map(normalizeKey).filter(Boolean);
    return candidates.some((candidate) => haystack.includes(candidate));
  }) ?? null;
}

function iconForActivity(item: SemanticToolActivity, plugins: PluginCatalogEntry[] = []): ActivityIcon {
  const plugin = pluginForActivity(item, plugins);
  const imageUrl = plugin?.icon && /^(https?:|data:image\/)/i.test(plugin.icon) ? plugin.icon : null;
  return {
    cat: item.interrupted ? "interrupted" : item.kind,
    imageUrl,
    label: plugin?.displayName ?? item.sourceKey ?? undefined,
  };
}

/** `plain` : l'icône de la CATÉGORIE, même pour un appel refusé ou
 * interrompu — la rangée garde son repère, l'état a sa propre colonne. */
export function activityIconForAction(action: ToolAction, plugins: PluginCatalogEntry[] = [], plain = false): ActivityIcon {
  const item = semanticActivity(action);
  return iconForActivity(plain ? { ...item, interrupted: false } : item, plugins);
}

export function activityIconForPhase(phase?: string): ActivityIcon | undefined {
  const cat = phase === "search" ? "search"
    : phase === "edit" ? "edit"
    : phase === "command" ? "command"
    : phase === "todo" ? "todo"
    : phase === "tool" ? "tool"
    : undefined;
  return cat ? { cat } : undefined;
}

/** Libellé présent et orienté intention pour l'unique activité du tour actif. */
export function activeToolLabel(action: Extract<AgentEvent, { kind: "tool" | "tool_update" }>): string {
  // Étape de raisonnement : le titre EST le libellé — aucune conjugaison. Une
  // pensée entière (transcription d'un sous-agent) y tient sur une ligne.
  if (action.name === "__thinking-step") return thoughtPreview(action.detail ?? "", true) || t("event.thinking");
  // La phrase de l'agent dit déjà ce que fait la commande, au présent.
  const phrase = toolPhrase(action);
  if (phrase) return phrase;
  const activity = semanticActivity(action);
  const target = activity.target;
  const cat = activity.kind;
  const status = action.kind === "tool_update" ? normalizedStatus(action.status) : "";
  if (cat === "command") {
    const completed = COMPLETED_STATUS.test(status);
    if (/\b(test|vitest|jest|pytest|cargo test|swift test|xcodebuild test)\b/iu.test(target)) {
      return t(completed ? "chat.activity-ran-tests" : "chat.activity-running-tests");
    }
    if (/\b(format|prettier|eslint --fix|rustfmt|cargo fmt)\b/iu.test(target)) {
      return t(completed ? "chat.activity-formatted" : "chat.activity-formatting");
    }
    if (completed) return target
      ? t("chat.activity-command-completed-target", { target: significantCommand(target) })
      : t("chat.activity-command-completed");
  }
  if (cat === "permission") return t("chat.activity-awaiting");
  if (cat === "search" || cat === "web") {
    const search = cat === "web" ? "chat.activity-web" : "chat.activity-searching";
    if (!target || !activity.aim) return t(search);
    return t(`${search}-${activity.aim === "text" ? "for" : "target"}`, { target });
  }
  const key = cat === "read" ? "chat.activity-reading"
    : cat === "list" ? "chat.activity-listing"
    : cat === "edit" ? "chat.activity-editing"
    : cat === "image" ? "chat.activity-image"
    : cat === "visualization" ? "chat.activity-visualization"
    : cat === "integration" ? "chat.activity-integration"
    : cat === "skill" ? "chat.activity-skill"
    : cat === "agent" ? "chat.activity-agent"
    : cat === "compaction" ? "chat.activity-compaction"
    : cat === "todo" ? "chat.activity-planning"
    : cat === "command" ? "chat.activity-command"
    : "chat.activity-tool";
  return target ? t(`${key}-target`, { target }) : t(key);
}

/** Un outil dont l'agent écrit encore les arguments, parfois longtemps : un
 * fichier se dit déjà avec les mots de l'étape qui suit ; une commande, un
 * agent ou une question se préparent et n'ont pas commencé. */
export function draftingLabel({ tool, path = "" }: { tool: string; path?: string }): string {
  if (tool === "AskUserQuestion") return t("chat.drafting-question");
  const action = { kind: "tool_update", id: "", name: tool, detail: path, output: "", status: "running" } as const;
  const { kind } = semanticActivity(action);
  return kind === "command" ? t("chat.drafting-command") : kind === "agent" ? t("chat.drafting-agent") : activeToolLabel(action);
}

export function toolClause(cat: ToolCat, n: number): string {
  switch (cat) {
    case "search":
    case "list": return t("tools.searched");
    case "web": return t("tools.web");
    case "todo": return t("tools.todo");
    case "read": return n > 1 ? t("tools.read-n", { n }) : t("tools.read-1");
    case "edit": return n > 1 ? t("tools.edit-n", { n }) : t("tools.edit-1");
    case "command": return n > 1 ? t("tools.cmd-n", { n }) : t("tools.cmd-1");
    default: return n > 1 ? t("tools.tool-n", { n }) : t("tools.tool-1");
  }
}

/** Catégories dont un singleton nomme sa cible (façon Hermes run-summary.ts,
 * MIT) — les commandes restent comptées : une commande finie n'a d'intérêt
 * nominatif qu'en direct, où activeToolLabel la porte déjà. */
const TARGET_CLAUSE_KEY: Partial<Record<SummaryPartKind, Parameters<typeof t>[0]>> = {
  "file-changes": "tools.summary.file-changes-target",
  exploration: "tools.summary.exploration-target",
  visualization: "tools.summary.visualization-target",
  images: "tools.summary.images-target",
  agents: "tools.summary.agents-target",
};

/** Une clause de bilan nomme un fichier par son nom, jamais par son chemin. */
function clauseTarget(kind: SummaryPartKind, target: string): string {
  if (kind !== "file-changes" && kind !== "exploration" && kind !== "images") return target;
  return baseName(target);
}

/** Le nommage exige une cible nominale : une recherche (`rg -n …`, web) ou un
 * listage portent une requête — parfois du bruit interne du provider (« other »
 * vu sur opencode) — pas un nom ; ils restent comptés. */
const NAMEABLE_ITEM_KINDS = new Set<ToolCat>(["read", "edit", "image", "visualization", "agent"]);

function summaryClause(kind: SummaryPartKind, items: SemanticToolActivity[]): string {
  if (items.length === 1) {
    const target = clauseTarget(kind, items[0].target);
    const targetKey = TARGET_CLAUSE_KEY[kind];
    if (target && targetKey && NAMEABLE_ITEM_KINDS.has(items[0].kind)) return t(targetKey, { target });
    return t(`tools.summary.${kind}-1`, { n: 1 });
  }
  return t(`tools.summary.${kind}-n`, { n: items.length });
}

/** Un fichier repris dix fois reste UN fichier modifié, et il a forcément été
 * lu : le bilan ne le compte et ne le nomme qu'une fois (« trace.py modifié »,
 * jamais « trace.py modifié, trace.py consulté »). */
function oncePerEditedFile(items: SemanticToolActivity[]): SemanticToolActivity[] {
  const edited: string[] = [];
  const seen = (item: SemanticToolActivity) => item.path !== "" && edited.some((path) => sameFile(path, item.path));
  const kept = items.filter((item) => {
    if (item.kind !== "edit") return true;
    if (seen(item)) return false;
    if (item.path) edited.push(item.path);
    return true;
  });
  return kept.filter((item) => item.kind !== "read" || !seen(item));
}

/** Même contrat que Codex : parties dans un ordre sémantique fixe et icône de
 * l'item représentatif de la première partie, jamais une catégorie dominante. */
export function summarizeActivity(actions: ToolAction[], plugins: PluginCatalogEntry[] = []): ToolActivitySummary {
  const items = distinctToolActions(actions).map(semanticActivity);
  // Une modification ratée n'a modifié aucun fichier : le petit anneau la dit.
  const held = items.filter(({ kind, action }) => (
    kind !== "edit" || action.kind !== "tool_update" || toolOutcome(action) !== "failed"));
  const byPart = new Map<SummaryPartKind, SemanticToolActivity[]>();
  for (const item of oncePerEditedFile(held.length ? held : items)) {
    const part = partKind(item.kind);
    const existing = byPart.get(part);
    if (existing) existing.push(item);
    else byPart.set(part, [item]);
  }
  const ordered = SUMMARY_ORDER.flatMap((kind) => {
    const partItems = byPart.get(kind);
    return partItems?.length ? [{ kind, items: partItems }] : [];
  });
  const clauses = ordered.map(({ kind, items: partItems }) => summaryClause(kind, partItems));
  const phrase = clauses.join(", ");
  // Bilan court d'un groupe : des comptes par catégorie, sans verbe — il
  // tient sur la ligne là où la phrase complète se coupait.
  const short = ordered.map(({ kind, items: partItems }) => (
    t(`tools.short.${kind}-${partItems.length === 1 ? "1" : "n"}`, { n: partItems.length }))).join(", ");
  const firstItem = ordered[0]?.items[0];
  // un nom de fichier ou une commande en tête de phrase garde sa casse
  // (« fig3_spatial.svg modifié », jamais « Fig3_spatial.svg ») — CHAT-07
  const firstTarget = ordered[0] ? clauseTarget(ordered[0].kind, ordered[0].items[0].target) : "";
  const startsWithTarget = !!firstTarget && phrase.startsWith(firstTarget);
  return {
    label: phrase ? (startsWithTarget ? phrase : phrase.charAt(0).toUpperCase() + phrase.slice(1)) : t("chat.activity"),
    shortLabel: short ? short.charAt(0).toUpperCase() + short.slice(1) : t("chat.activity"),
    icon: firstItem ? iconForActivity(firstItem, plugins) : undefined,
    actionCount: items.length,
    parts: ordered.map(({ kind, items: partItems }) => ({ kind, count: partItems.length })),
    single: ordered.length === 1 && ordered[0].items.length === 1 && (held.length === items.length || items.length === 1)
      ? ordered[0].items[0].action : undefined,
  };
}

export function summarizeTools(actions: ToolAction[]): string {
  return summarizeActivity(actions).label;
}

/** Segments du bilan cumulatif du tour actif — mêmes clauses que le bilan
 * replié, mais en morceaux séparés pour que l'UI éclaire la catégorie qui
 * vient de bouger (`live` = celle de l'action la plus récente). */
export function activitySegments(actions: ToolAction[]): { text: string; live: boolean }[] {
  const distinct = distinctToolActions(actions);
  const items = distinct.map(semanticActivity);
  const lastItem = items[items.length - 1];
  const liveKind = lastItem ? partKind(lastItem.kind) : null;
  const byPart = new Map<SummaryPartKind, SemanticToolActivity[]>();
  for (const item of items) {
    const part = partKind(item.kind);
    const existing = byPart.get(part);
    if (existing) existing.push(item);
    else byPart.set(part, [item]);
  }
  return SUMMARY_ORDER.flatMap((kind) => {
    const partItems = byPart.get(kind);
    return partItems?.length ? [{ text: summaryClause(kind, partItems), live: kind === liveKind }] : [];
  });
}

/** Signature de progrès du tour (façon Hermes turn-activity.ts, MIT) : change
 * exactement quand le tour avance visiblement. Le statut fait partie de la
 * clé — un résultat qui arrive MUTE l'appel déjà affiché : sans lui, un outil
 * qui se termine se lirait comme du silence et daterait mal l'attente. */
export function turnProgressSignature(actions: ToolAction[], thoughtLength: number, answerLength = 0): string {
  const calls = distinctToolActions(actions)
    .map((a) => (a.kind === "tool_update" ? `${a.id}:${a.status ?? ""}` : a.name))
    .join("|");
  return `${calls}#${thoughtLength}#${answerLength}`;
}

/** Lignes du ticker une-ligne (façon Hermes ToolRunTicker, MIT) : une par
 * action distincte, clé stable par identité d'appel pour que React fasse
 * glisser le bandeau au lieu de le reconstruire — pas de fenêtre glissante,
 * qui ferait sauter le bandeau d'un cran à chaque éviction ; le nombre
 * d'actions d'un tour borne naturellement le reel. La dernière ligne est
 * l'action courante ; les précédentes gardent leur libellé au passé. */
export function tickerRows(
  actions: ToolAction[],
): { key: string; label: string; pre?: string; code?: string; post?: string }[] {
  return distinctToolActions(actions).map((action, offset) => {
    const key = action.kind === "tool_update" ? `tick:${action.id}` : `tick:${offset}:${action.name}`;
    const label = activeToolLabel(action);
    // Segment commande isolé pour le rendu mono : seulement quand le libellé
    // interpole réellement la commande (les lignes nominales — « Running
    // tests », lectures — restent en un seul morceau).
    const activity = semanticActivity(action);
    if (activity.kind === "command") {
      const code = significantCommand(activity.target);
      const idx = code ? label.lastIndexOf(code) : -1;
      if (idx >= 0) {
        return { key, label, pre: label.slice(0, idx), code, post: label.slice(idx + code.length) };
      }
    }
    return { key, label };
  });
}

const TOOL_GLYPHS: Record<string, LucideIcon> = {
  command: SquareTerminalIcon, thinking: LightbulbIcon, edit: PencilIcon, search: SearchIcon,
  read: BookOpenIcon, list: FolderIcon, web: GlobeIcon, todo: ListChecksIcon,
  permission: ShieldCheckIcon, image: ImagesIcon, visualization: ChartColumnIcon,
  integration: Link2Icon, skill: GraduationCapIcon, agent: NetworkIcon, compaction: ShrinkIcon,
  interrupted: BanIcon, mixed: LayersIcon,
};

export function ToolGlyph({ icon }: { icon: ActivityIcon }) {
  if (icon.imageUrl) {
    return <img className="ui-activity-source-icon" src={icon.imageUrl} alt="" title={icon.label} />;
  }
  const Glyph = TOOL_GLYPHS[icon.cat] ?? BoxIcon;
  return <Glyph size={14} />;
}

/** Chevron trait fin partagé (remplace les ▸/▾ texte, hors système). */
/** Le chevron d'une ligne qui se déplie : il tourne, il ne change pas de dessin. */
export function Tick({ open }: { open?: boolean }) {
  return <ChevronRightIcon className={cx("tool-tick", open && "is-open")} size={12} />;
}

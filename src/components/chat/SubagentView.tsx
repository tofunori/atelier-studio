import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { ThreadEventStoreContext, useAgentTranscript } from "../../hooks/useThreadEvents";
import { ChatPaneHidden } from "./useStreamVisibility";
import type { AgentEvent } from "../../lib/ws";
import type { PluginCatalogEntry } from "../../lib/plugins";
import type { TranscriptView } from "../../lib/settings";
import { t } from "../../lib/i18n";
import { normalizeMathDelimiters } from "../../lib/markdown";
import { IconButton, RowButton } from "../ui";
import { ActivityStep } from "./ActivityBatch";
import { AgentDuration, type AgentDisplay } from "./AgentActivity";
import { agentTitle, currentAgentActivity, opaqueAgentText, readableAgentTool, subagentTranscript } from "./agentText";
import { MdBody, MD_COMPONENTS, MD_COMPONENTS_STREAMING, useMdPlugins } from "./md";
import { buildChatTurnViewModels, type ToolAction } from "../../lib/chat/turnViewModel";
import type { ActivityAction } from "./groupActivityRows";
import { activeToolLabel, distinctToolActions, ToolStateGlyph } from "./toolPresentation";
import { toolOutcome, ToolVerdictsContext, useToolVerdicts } from "./toolVerdicts";
import { TurnActivityStatus } from "./turns";

import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
type Block =
  | { kind: "step"; key: string; actions: ActivityAction[] }
  | { kind: "prose"; key: string; text: string; streaming: boolean; error: boolean };

/** Une pensée du transcript. Celle qui s'écrit porte son texte elle-même : le
 * canal vivant du fil n'écoute que l'agent principal (`index` négatif). */
function thoughtAction(event: Extract<AgentEvent, { kind: "thinking" | "thinking_live" }>): ActivityAction {
  const base = { kind: "tool", name: "__thinking-step", detail: event.text } as const;
  if (event.kind === "thinking_live") {
    return { ...base, live: { index: -1, before: "", text: event.text, since: event.ts } };
  }
  return event.startedAt && event.ts ? { ...base, thoughtMs: Math.max(0, event.ts - event.startedAt) } : base;
}

/** Le transcript dans l'ordre : chaque suite d'outils et de pensées devient
 * une étape (la même ligne que dans le fil), chaque texte un paragraphe. */
function transcriptBlocks(events: AgentEvent[]): Block[] {
  const blocks: Block[] = [];
  let step: Extract<Block, { kind: "step" }> | null = null;
  subagentTranscript(events).forEach((event, index) => {
    if (event.kind === "tool" || event.kind === "tool_update" || event.kind === "thinking" || event.kind === "thinking_live") {
      if (!step) {
        step = { kind: "step", key: `step-${index}`, actions: [] };
        blocks.push(step);
      }
      step.actions.push(event.kind === "thinking" || event.kind === "thinking_live"
        ? thoughtAction(event) : readableAgentTool(event));
      return;
    }
    step = null;
    const text = event.kind === "error" ? event.message : event.text;
    if (text.trim()) blocks.push({ kind: "prose", key: `prose-${index}`, text, streaming: event.kind === "streaming", error: event.kind === "error" });
  });
  return blocks;
}

/** Ce que fait le sous-agent à l'étape en cours, avec les mots du fil. */
function stepStatus(actions: ActivityAction[]) {
  const running = distinctToolActions(actions).filter((action) => action.kind === "tool_update" && toolOutcome(action) === "running");
  if (!running.length) return { liveKind: "working", liveLabel: t("chat.subagent-working") };
  return {
    liveKind: "action",
    liveLabel: running.length > 1 ? t("chat.tools-running", { n: running.length }) : activeToolLabel(running[0]),
  };
}

function ChevronIcon({ back = false }: { back?: boolean }) {
  return back ? <ChevronLeftIcon size={12} /> : <ChevronRightIcon size={12} />;
}

/** Ce que la vue montre autour du transcript : mission, rapport de repli
 * et ligne vivante. */
function viewParts(agent: AgentDisplay, events: AgentEvent[], blocks: Block[]) {
  const working = agent.status === "working";
  const prompt = agent.prompt && !opaqueAgentText(agent.prompt) ? agent.prompt : null;
  // Sous-agent sans transcript lisible (Claude d'avant la relecture du disque,
  // ou fichier absent) : son dernier message d'état tient lieu de rapport.
  // Un message d'état qui ne fait que répéter la mission (titre) n'est pas un
  // rapport : la vue dit alors qu'aucun compte rendu n'a été enregistré.
  const message = agent.statusMessage?.trim();
  const fallback = !blocks.length && !working && message && !opaqueAgentText(message)
    && message !== agent.description?.trim() ? message : null;
  // Avec un transcript, l'étape en cours dit déjà l'outil qui tourne ; après un
  // texte, la ligne vivante dit seulement que l'agent travaille. Sans
  // transcript, sa dernière activité.
  const live = !working ? null : blocks.length ? t("chat.subagent-working") : currentAgentActivity(agent, events, true);
  return { working, prompt, fallback, live, empty: !blocks.length && !fallback && !working };
}

function stateOutcome(status: AgentDisplay["status"]) {
  return status === "working" ? "running" : status === "done" ? "done" : status === "failed" ? "failed" : "none";
}

const SubagentProse = memo(function SubagentProse({ text, streaming = false, error = false }: { text: string; streaming?: boolean; error?: boolean }) {
  const mdPlugins = useMdPlugins();
  return (
    <div className={`subagent-prose msg typeset typeset-chat${error ? " is-error" : ""}`}>
      <MdBody text={normalizeMathDelimiters(text)} streaming={streaming}
        remarkPlugins={mdPlugins.remark} rehypePlugins={mdPlugins.rehype}
        components={streaming ? MD_COMPONENTS_STREAMING : MD_COMPONENTS} />
    </div>
  );
});

function SubagentViewHeader({ agent, title, threadTitle, onClose }: {
  agent: AgentDisplay; title: string; threadTitle: string; onClose: () => void;
}) {
  return (
    <header className="subagent-view-header">
      <IconButton label={t("chat.subagent-back")} onClick={onClose}><ChevronIcon back /></IconButton>
      <nav className="subagent-crumb" aria-label={t("chat.subagent-crumb")}>
        <RowButton className="subagent-crumb-thread" onClick={onClose}>{threadTitle}</RowButton>
        <span className="subagent-crumb-sep"><ChevronIcon /></span>
        <span className="subagent-crumb-title" aria-current="page">{title}</span>
        {agent.description ? <span className="subagent-crumb-type">{agent.displayName}</span> : null}
      </nav>
      <span className="subagent-view-state" role="status">
        <AgentDuration agent={agent} />
        <span className="tool-status"><ToolStateGlyph outcome={stateOutcome(agent.status)} /></span>
      </span>
    </header>
  );
}

/** Un sous-agent lu à la place du chat : sa mission, puis son travail en
 * direct sur la grille du fil, jusqu'à son rapport. Le fil d'Ariane, la
 * flèche ou Échap ramènent au chat, resté monté dessous à sa position. */
export function SubagentView({ agent, events: initial, threadTitle, onClose, renderToolLine, plugins, view, threadId }: {
  agent: AgentDisplay;
  events: AgentEvent[];
  threadTitle: string;
  onClose: () => void;
  renderToolLine: (action: ToolAction, offset: number, bare?: boolean) => ReactNode;
  plugins?: PluginCatalogEntry[];
  view?: TranscriptView;
  threadId?: string | null;
}) {
  const store = useContext(ThreadEventStoreContext);
  const visible = !useContext(ChatPaneHidden);
  const events = useAgentTranscript(store, agent.threadId, visible, initial);
  const blocks = useMemo(() => transcriptBlocks(events), [events]);
  const title = agentTitle(agent);
  const { working, prompt, fallback, live, empty } = viewParts(agent, events, blocks);
  const lastBlock = blocks[blocks.length - 1];
  const workingStep = working && lastBlock?.kind === "step" ? lastBlock : null;
  // Ses outils ont leurs propres verdicts : ceux du fil ne parlent pas d'eux.
  const verdicts = useToolVerdicts(events, useMemo(() => buildChatTurnViewModels(events, working ? 0 : null), [events, working]));

  useEffect(() => {
    if (!visible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, visible]);

  // Suit le bas tant que le lecteur y est, comme le fil ; un défilement vers
  // le haut le laisse lire en paix.
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (visible && el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [events, agent.status, visible]);

  return (
    <section className="subagent-view" data-testid="subagent-view" data-agent-status={agent.status}
      data-activity-hidden={!visible || undefined} aria-label={title}>
      <SubagentViewHeader agent={agent} title={title} threadTitle={threadTitle} onClose={onClose} />
      <div className="subagent-view-scroll" ref={scrollRef}
        onScroll={(event) => {
          if (!visible) return;
          const el = event.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}>
        <div className="subagent-view-body" data-testid="agent-transcript">
          {prompt ? <div className="subagent-mission">
            <div className="subagent-mission-label">{t("chat.subagent-mission")}</div>
            <div className="subagent-mission-text">{prompt}</div>
          </div> : null}
          <ToolVerdictsContext.Provider value={verdicts}>
            {blocks.map((block) => block.kind === "step"
              ? <ActivityStep key={block.key} actions={block.actions} plugins={plugins} renderToolLine={renderToolLine}
                  onOpenAgent={() => {}} view={view} threadId={threadId}
                  active={block === workingStep} {...(block === workingStep ? stepStatus(block.actions) : {})} />
              : <SubagentProse key={block.key} text={block.text} streaming={block.streaming} error={block.error} />)}
          </ToolVerdictsContext.Provider>
          {fallback ? <SubagentProse text={fallback} /> : null}
          {live && !workingStep ? <div className="working-stack subagent-view-live">
            <TurnActivityStatus label={live} kind="action" since={agent.startTs} />
          </div> : null}
          {empty ? <p className="subagent-view-empty" data-testid="agent-transcript-empty">
            {t("chat.subagent-no-transcript")}</p> : null}
        </div>
      </div>
      <footer className="subagent-view-foot"><kbd>{t("chat.subagent-esc-key")}</kbd><span>{t("chat.subagent-esc-hint")}</span></footer>
    </section>
  );
}

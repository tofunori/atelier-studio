import { useEffect, useRef, useState } from "react";
import { ArrowUp, MessageCircle, Plus, X } from "lucide-react";
import { t } from "../lib/i18n";
import { ChevronIcon } from "./icons";
import { AgentProse } from "./chat/md";
import { useThreadEvents } from "../hooks/useThreadEvents";
import type { ThreadEventStore } from "../lib/threadEventStore";
import { usePromptBinding, type PromptSource } from "../lib/chatDraftStore";
import { Button } from "./ui/Button";
import { IconButton } from "./ui/IconButton";
import { RowButton } from "./ui/RowButton";
import "./ReadingChatOverlay.css";

type Props = {
  threadId: string | null; store: ThreadEventStore; topLayer: boolean;
  prompt?: string; onPromptChange?(value: string): void;
  /** Brouillon du composer lu dans le store (prioritaire) : pas de rendu d'App par frappe. */
  promptSource?: PromptSource;
  count: number; disabled: boolean; working: boolean;
  onSend(annotationsOnly: boolean): void; onClear(): void;
  onAttach?(): void; files?: string[];
  feedback?: string;
};
export function ReadingChatOverlay(props: Props) {
  const {threadId, store, topLayer, count, disabled, working} = props;
  const events = useThreadEvents(store, threadId);
  const [prompt, setPrompt] = usePromptBinding(props.promptSource, props.prompt, props.onPromptChange);
  const latest = [...events].reverse().find(event => event.kind === "text" || event.kind === "streaming");
  const [expanded, setExpanded] = useState(false);
  const composer = useRef<HTMLDivElement>(null), annotations = useRef<HTMLDivElement>(null);
  useEffect(() => { setExpanded(false); }, [threadId]);
  // The fullscreen iframe itself lives in the browser top layer. These two
  // small popovers must join it; a large z-index alone cannot cover that iframe.
  useEffect(() => {
    if (!topLayer) return;
    const nodes = [composer.current, annotations.current].filter((node): node is HTMLDivElement => !!node);
    nodes.forEach(node => node.showPopover?.());
    return () => nodes.forEach(node => { try { node.hidePopover?.(); } catch { /* detached */ } });
  }, [topLayer, count > 0]);
  return <>
    {count > 0 && <div ref={annotations} popover={topLayer ? "manual" : undefined} className="reading-annotation-queue" role="group" aria-label={t("reading.queue")}>
      <span>{t("reading.count", { n: count })}</span>
      <IconButton onClick={props.onClear} label={t("reading.clear")}><X /></IconButton>
      <IconButton className="reading-send" disabled={disabled} onClick={() => props.onSend(true)} label={t("reading.send-notes")}><ArrowUp /></IconButton>
    </div>}
    <div ref={composer} popover={topLayer ? "manual" : undefined} className="reading-chat-overlay">
      <RowButton className="reading-latest-toggle" aria-expanded={expanded} aria-controls="reading-latest-response" onClick={() => setExpanded(value => !value)}>
        <MessageCircle /><span>{t(working ? "reading.working" : "reading.latest")}</span><ChevronIcon size={12} open={expanded} />
      </RowButton>
      {expanded && <section id="reading-latest-response" className="reading-latest-response chat-md" aria-label={t("reading.latest")}>
        {latest && "text" in latest ? <AgentProse text={latest.text} streaming={latest.kind === "streaming"} /> : <p className="reading-chat-empty">{t("reading.none")}</p>}
      </section>}
      <form className="reading-chat-input" onSubmit={event => {event.preventDefault(); props.onSend(false);}}>
        {props.onAttach && <IconButton label={t("reading.attach")} onClick={props.onAttach}><Plus /></IconButton>}
        <textarea aria-label={t("reading.write-label")} placeholder={t("reading.write")} rows={1} value={prompt} onChange={event => setPrompt(event.target.value)} onKeyDown={event => {
          if(event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing){event.preventDefault(); if(!disabled && (prompt.trim() || count || props.files?.length)) props.onSend(false);}
        }} />
        <Button className="reading-send" type="submit" variant="ghost" size="icon-sm" aria-label={t("reading.send")} disabled={disabled || (!prompt.trim() && !count && !props.files?.length)}><ArrowUp /></Button>
      </form>
      {!!props.files?.length && <div className="reading-chat-files">{props.files.join(" · ")}</div>}
      {props.feedback && <div className="reading-chat-files" role="status">{props.feedback}</div>}
    </div>
  </>;
}

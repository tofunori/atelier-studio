import { isDiscussionContext } from "../../lib/discussions";
import { useState } from "react";
import { t } from "../../lib/i18n";
import type { Thread } from "../../lib/ws";
import { CHAT_SEALS, ChatSeal, chatSealFor, type ChatSealId } from "./ChatSeal";
import { IconButton } from "../ui/IconButton";
import { LazyDropdownMenu } from "../ui/LazyDropdownMenu";
import { RailSignalMark } from "../RailSignalMark";
import { signalLabel } from "../../lib/railSignalLabel";
import type { RailSignal } from "../../lib/railSignals";

export type RailFavoritesProps = {
  threads: Thread[];
  activeId: string | null;
  unread?: Set<string>;
  /** signal de chaque fil (lib/railSignals) ; remplace le seul point « non lu » */
  signals?: Record<string, RailSignal>;
  seals?: Record<string, string>;
  onSetSeal?: (id: string, seal: ChatSealId) => void;
  onOpen: (thread: Thread) => void;
  onToggle: (id: string) => void;
  onReorder: (from: string, to: string) => void;
};

export default function RailFavorites(p: RailFavoritesProps) {
  const [drag, setDrag] = useState<string | null>(null);
  const [context, setContext] = useState<string | null>(null);
  const title = (th: Thread) => th.title?.trim() || t("tabs.untitled");
  const project = (th: Thread) => isDiscussionContext(th.projectRoot) ? t("discussions.one") : th.projectRoot.split("/").filter(Boolean).pop() || t("highlights.no-project");
  const isUnread = (th: Thread) => p.unread?.has(th.id) && th.id !== p.activeId && th.status !== "running";
  const signalOf = (th: Thread): RailSignal | null => p.signals ? p.signals[th.id] ?? null : null;
  const stateText = (th: Thread) => {
    const signal = signalOf(th);
    if (signal) return signalLabel(signal);
    return isUnread(th) ? signalLabel("unread") : "";
  };
  return <div className="rail-favorites" role="group" aria-label={t("rail.pinned")}>
    {p.threads.map(th => <LazyDropdownMenu key={th.id}
      open={context === th.id} onOpenChange={open => { if (!open) setContext(null); }} side="right"
      items={[
        { key: "open", label: t("action.open-chat"), onSelect: () => p.onOpen(th) },
        ...(p.onSetSeal ? [{ key: "seal", label: t("rail.change-icon"), children: CHAT_SEALS.map(seal => ({
          key: seal.id, label: <span className="chat-seal-option"><ChatSeal seal={seal.id} />{t(`seal.${seal.id}`)}</span>,
          checked: chatSealFor(th.id, p.seals) === seal.id,
          keepOpen: false,
          onSelect: () => p.onSetSeal?.(th.id, seal.id),
        })) }] : []),
        { key: "unpin", label: t("action.unpin-tab"), onSelect: () => p.onToggle(th.id) },
        { key: "first", label: t("rail.first"), disabled: p.threads[0]?.id === th.id,
          onSelect: () => p.onReorder(th.id, p.threads[0].id) },
      ]}
      trigger={<IconButton
          className={`rail-favorite ${p.activeId === th.id ? "on" : ""}`}
          label={`${title(th)} — ${project(th)}${stateText(th) ? ` — ${stateText(th)}` : ""}`} title={`${title(th)}\n${project(th)}${stateText(th) ? `\n${stateText(th)}` : ""}`} aria-pressed={p.activeId === th.id}
          draggable onDragStart={e => { setDrag(th.id); e.dataTransfer.setData("text/plain", th.id); }}
          onDragEnd={() => setDrag(null)}
          onDragOver={e => { if (drag && drag !== th.id) e.preventDefault(); }}
          onDrop={e => { e.preventDefault(); if (drag && drag !== th.id) p.onReorder(drag, th.id); setDrag(null); }}
          onClick={e => { e.preventDefault(); p.onOpen(th); }}
          onContextMenu={e => { e.preventDefault(); setContext(th.id); }}
          onKeyDown={e => { if (["Enter", " "].includes(e.key)) { e.preventDefault(); p.onOpen(th); return; } if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); setContext(th.id); } }}
        ><ChatSeal seal={chatSealFor(th.id, p.seals)} />{p.signals
          ? <RailSignalMark signal={signalOf(th)} />
          : isUnread(th) && <span className="rail-favorite-unread" aria-hidden="true" />}</IconButton>}
    />)}
  </div>;
}

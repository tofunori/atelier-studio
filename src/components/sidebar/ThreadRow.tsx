// Un chat dans la colonne : une ligne. Le titre, puis l'heure ou le signal qui
// la remplace. Le bouton principal ouvre le chat ; les actions (chats reliés,
// épingler, ⋯) sont ses voisins, jamais dedans, et prennent la place de l'heure
// au survol ou au clavier.
import type { DragEventHandler, MouseEvent, Ref } from "react";
import { ChevronRightIcon, Clock3Icon, EllipsisIcon, PinIcon } from "lucide-react";
import { ageText, agoText } from "../../lib/dateText";
import { t } from "../../lib/i18n";
import { providerName } from "../../lib/providerName";
import { signalLabel, type RailSignal } from "../../lib/railSignalLabel";
import type { ConversationFamily } from "../../lib/threadLinks";
import type { Thread } from "../../lib/ws";
import { ForkBranchIcon } from "../icons";
import { RailSignalMark } from "../RailSignalMark";
import { Input } from "../shadcn/input";
import { IconButton, RowButton } from "../ui";
import { LazyDropdownMenu, type LazyDropdownMenuItem } from "../ui/LazyDropdownMenu";
import { ChatSeal, type ChatSealId } from "./ChatSeal";
import { ConversationFamilyMarker } from "./ConversationFamilyMarker";
import { rawThreadTitle, threadTitle } from "./threadTitle";

/** Glisser une rangée pour la ranger ailleurs dans sa liste. */
export type RowDrag = {
  over: boolean;
  onDragStart: DragEventHandler;
  onDragOver: DragEventHandler;
  onDragLeave: DragEventHandler;
  onDrop: DragEventHandler;
  onDragEnd: DragEventHandler;
};

export type ThreadRowProps = {
  thread: Thread;
  /** « child » : lancé par un autre chat, rangé dessous */
  kind: "pinned" | "chat" | "child";
  active: boolean;
  signal: RailSignal | null;
  /** ce que le chat demande, en une ligne */
  note?: string;
  selected?: boolean;
  /** sceau d'un chat épinglé : son repère dans la colonne repliée */
  seal?: ChatSealId;
  /** projet d'un chat épinglé, dit dans l'infobulle */
  project?: string;
  /** état d'un fil lancé par un autre chat */
  state?: string;
  heartbeat?: boolean;
  linkedCount?: number;
  /** bifurcation : profondeur et titre du chat d'origine */
  fork?: { depth: number; parentTitle: string };
  family?: ConversationFamily;
  familyPreviewed?: boolean;
  onOpenFamilyThread?: (thread: Thread) => void;
  onUnlinkFamilyThread?: (childThreadId: string) => void;
  onFamilyPreviewChange?: (familyId: string, previewed: boolean) => void;
  /** chats rangés dessous : leur nombre et la bascule */
  nested?: { count: number; open: boolean; onToggle: () => void };
  favorite?: boolean;
  onToggleFavorite?: () => void;
  editing?: { text: string; ref: Ref<HTMLInputElement>; onChange: (text: string) => void; onCommit: () => void; onCancel: () => void };
  drag?: RowDrag;
  onClick: (event: MouseEvent) => void;
  onRename?: () => void;
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  menuItems: LazyDropdownMenuItem[];
};

function forkText(fork: { depth: number; parentTitle: string }): string {
  return fork.depth > 1
    ? t("sidebar.forkedDepth", { title: fork.parentTitle, depth: fork.depth })
    : t("sidebar.forkedFrom", { title: fork.parentTitle });
}

/** Ce que la ligne dit au survol et à la voix, au-delà du titre. */
function details(p: ThreadRowProps): string[] {
  return [
    p.state ?? (p.signal ? signalLabel(p.signal) : null),
    p.fork ? forkText(p.fork) : null,
    p.heartbeat ? t("automations.heartbeat-active") : null,
    p.linkedCount ? t("linkedConversation.relatedCount", { count: p.linkedCount }) : null,
  ].filter((text): text is string => !!text);
}

export function ThreadRow(p: ThreadRowProps) {
  const { thread, kind, signal, fork, family, nested, editing, drag } = p;
  const title = threadTitle(thread);
  const more = details(p);
  const tip = [
    rawThreadTitle(thread),
    [p.project, providerName(thread.provider), agoText(thread.updatedAt)].filter(Boolean).join(" · "),
    ...(p.note ? [p.note, ...more.slice(1)] : more),
  ].join("\n");

  return (
    <li
      className="side-item side-thread"
      data-kind={kind}
      data-active={p.active || undefined}
      data-selected={p.selected || undefined}
      data-menu={p.menuOpen || undefined}
      data-related={p.familyPreviewed || undefined}
      data-over={drag?.over || undefined}
      data-family-id={family?.id}
    >
      {editing ? (
        <Input
          ref={editing.ref}
          className="side-rename"
          aria-label={t("sidebar.rename")}
          value={editing.text}
          onChange={(event) => editing.onChange(event.target.value)}
          onBlur={editing.onCommit}
          onKeyDown={(event) => {
            if (event.key === "Enter") editing.onCommit();
            if (event.key !== "Escape") return;
            event.preventDefault();
            editing.onCancel();
          }}
        />
      ) : (
        <RowButton
          className="side-row side-chat"
          aria-current={p.active ? "true" : undefined}
          aria-label={more.length ? `${title} · ${more.join(" · ")}` : undefined}
          title={tip}
          draggable={drag ? true : undefined}
          onDragStart={drag?.onDragStart}
          onDragOver={drag?.onDragOver}
          onDragLeave={drag?.onDragLeave}
          onDrop={drag?.onDrop}
          onDragEnd={drag?.onDragEnd}
          onClick={p.onClick}
          onDoubleClick={p.onRename}
          onContextMenu={(event) => { event.preventDefault(); p.onMenuOpenChange(true); }}
        >
          {p.seal && (
            <span className="side-ico" aria-hidden="true">
              <ChatSeal seal={p.seal} />
              <span className="side-corner"><RailSignalMark signal={signal} /></span>
            </span>
          )}
          <span className="side-label">{title}</span>
          <span className="side-end" aria-hidden={signal ? true : undefined}>
            {fork && (
              <span className="side-mark" aria-hidden="true">
                <ForkBranchIcon size={12} />
                {fork.depth > 1 && fork.depth}
              </span>
            )}
            {p.heartbeat && <span className="side-mark" aria-hidden="true"><Clock3Icon size={12} /></span>}
            {signal
              ? <RailSignalMark signal={signal} />
              : <time dateTime={thread.updatedAt} aria-label={agoText(thread.updatedAt)}>{ageText(thread.updatedAt)}</time>}
          </span>
        </RowButton>
      )}
      {nested && (
        <IconButton
          size="s"
          className="side-twist"
          label={t(nested.open ? "sidebar.children-hide" : "sidebar.children-show", { title })}
          aria-expanded={nested.open}
          onClick={nested.onToggle}
        >
          <ChevronRightIcon size={12} />
        </IconButton>
      )}
      {!editing && (
        <span className="side-acts">
          {family && p.onOpenFamilyThread && p.onFamilyPreviewChange && (
            <ConversationFamilyMarker
              family={family}
              currentThreadId={thread.id}
              onOpenThread={p.onOpenFamilyThread}
              onUnlinkThread={p.onUnlinkFamilyThread}
              onPreviewChange={p.onFamilyPreviewChange}
            />
          )}
          {p.onToggleFavorite && (
            <IconButton
              size="s"
              className="side-act"
              label={t(p.favorite ? "action.unpin-tab" : "action.pin")}
              title={t(p.favorite ? "action.unpin-tab" : "action.pin")}
              aria-pressed={p.favorite}
              onClick={p.onToggleFavorite}
            >
              <PinIcon size={14} fill={p.favorite ? "currentColor" : "none"} aria-hidden="true" />
            </IconButton>
          )}
          <LazyDropdownMenu
            open={p.menuOpen}
            onOpenChange={p.onMenuOpenChange}
            label={t("thread.more-actions")}
            align="end"
            className="side-menu"
            trigger={
              <IconButton size="s" className="side-act" label={t("thread.more-actions")} aria-haspopup="menu">
                <EllipsisIcon size={14} />
              </IconButton>
            }
            items={p.menuItems}
          />
        </span>
      )}
    </li>
  );
}

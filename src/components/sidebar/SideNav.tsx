// Rangées du haut de la colonne : écrire, ce qui attend, et les deux vues qui
// prennent la place de la liste. Un second clic sur une vue ouverte ramène aux
// projets.
import type { ReactNode } from "react";
import { ClockIcon, HighlighterIcon, SquarePenIcon } from "lucide-react";
import { t } from "../../lib/i18n";
import type { ViewId } from "../../lib/settings";
import { onMac, shortcutLabel } from "../../lib/shortcutLabel";
import { LazyBoundary, lazyWithRetry } from "../LazyBoundary";
import type { RailInboxProps } from "../RailInbox";
import { RowButton } from "../ui/RowButton";
import { InboxRow } from "./InboxRow";

const RailInbox = lazyWithRetry<RailInboxProps>(() => import("../RailInbox"));

export function SideNav(p: {
  view: ViewId;
  inbox: RailInboxProps;
  onNewChat: () => void;
  onSelectView: (view: ViewId) => void;
}) {
  const row = (view: ViewId, icon: ReactNode, label: string) => (
    <div className="side-item" data-active={p.view === view || undefined}>
      <RowButton
        className="side-row"
        aria-current={p.view === view ? "page" : undefined}
        title={label}
        onClick={() => p.onSelectView(p.view === view ? "chats" : view)}
      >
        <span className="side-ico" aria-hidden="true">{icon}</span>
        <span className="side-label">{label}</span>
      </RowButton>
    </div>
  );
  return (
    <div className="side-nav">
      <div className="side-item">
        <RowButton className="side-row" title={t("action.new-chat")} aria-keyshortcuts={`${onMac() ? "Meta" : "Control"}+N`} onClick={p.onNewChat}>
          <span className="side-ico" aria-hidden="true"><SquarePenIcon size={16} /></span>
          <span className="side-label">{t("action.new-chat")}</span>
          <span className="side-end side-hint" aria-hidden="true">{shortcutLabel("mod+N")}</span>
        </RowButton>
      </div>
      <div className="side-item">
        <LazyBoundary fallback={<InboxRow aria-disabled="true" />}><RailInbox {...p.inbox} /></LazyBoundary>
      </div>
      {row("highlights", <HighlighterIcon size={16} />, t("view.highlights"))}
      {row("automations", <ClockIcon size={16} />, t("automations.title"))}
    </div>
  );
}

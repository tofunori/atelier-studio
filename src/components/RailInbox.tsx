// Boîte « À traiter » (piste B, 2026-10-21) : un seul endroit pour tout ce qui
// réclame un geste — autorisation ou question en attente, tour en échec,
// réponse non lue, conversion d'article échouée. Les signaux de la colonne
// disent OÙ ; la boîte dit QUOI, et y mène en un clic. Chargée à part de
// l'entrée (budget JS plein, cf. scripts/check_entry_budget.mts).
import { useState, useSyncExternalStore } from "react";
import { articleImportSnapshot, subscribeArticleImport } from "../lib/articleImports";
import { t } from "../lib/i18n";
import { useIntegrations } from "../lib/integrations";
import type { RailSignal } from "../lib/railSignalLabel";
import type { AttentionMap } from "../lib/railSignals";
import type { Thread } from "../lib/ws";
import { Popover, PopoverTrigger } from "./ui/Popover";
import { MenuPanelContent } from "./ui/MenuPanel";
import RailInboxPanel from "./RailInboxPanel";
import { InboxRow } from "./sidebar/InboxRow";
import "./RailInbox.css";

export type RailInboxProps = {
  /** signal de chaque fil (même source que les puces) */
  signals: Record<string, RailSignal>;
  threads: readonly Thread[];
  attention: AttentionMap;
  unread: ReadonlySet<string>;
  activeId: string | null;
  onOpen: (threadId: string) => void;
  onMarkAllRead: () => void;
};

export default function RailInbox(p: RailInboxProps) {
  const [open, setOpen] = useState(false);
  const imports = useSyncExternalStore(subscribeArticleImport, articleImportSnapshot);
  const ragdocOn = useIntegrations().effective.ragdoc;
  const articleFailures = ragdocOn ? imports.jobs.filter((job) => job.phase === "error").length : 0;
  const signals = Object.values(p.signals);
  const count = signals.filter((signal) => signal !== "run").length + articleFailures;
  const waiting = signals.includes("wait");
  const label = count ? t("inbox.label", { n: count }) : t("inbox.label-empty");

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<InboxRow count={count} waiting={waiting} aria-label={label} aria-haspopup="dialog" />} />
      <MenuPanelContent className="rail-inbox" side="right" align="start" sideOffset={8} aria-label={t("sidebar.to-review")}>
        {open && <RailInboxPanel {...p} ragdocOn={ragdocOn} jobs={imports.jobs} onClose={() => setOpen(false)} />}
      </MenuPanelContent>
    </Popover>
  );
}

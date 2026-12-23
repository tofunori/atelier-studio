import { eventLabel, t } from "../../lib/i18n";
import { providerName } from "../../lib/providerName";
import { ScrollArea } from "../shadcn/scroll-area";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { RowButton } from "../ui/RowButton";
import { formatCost, timeKey } from "./gitSurfaceModel";
import type { LedgerEntry } from "./types";
import type { GitSurfaceController } from "./useGitSurfaceController";

function filesLabel(entry: LedgerEntry) {
  const count = entry.filesChanged?.length ?? 0;
  return count ? t("git.files", { count, plural: count > 1 ? "s" : "" }) : "";
}

export function GitJournalView({ controller }: { controller: GitSurfaceController }) {
  if (controller.groupedEntries.length === 0) {
    return <EmptyState title={t("git.entries-empty")} description={t("git.journal-empty-help")} />;
  }
  return (
    <ScrollArea className="ledger-view">
      {controller.groupedEntries.map(([day, entries]) => (
        <section key={day} className="ledger-day">
          <h3 className="ledger-day-title">{day}</h3>
          {entries.map((entry) => {
            const rowId = `${entry.ts}:${entry.threadId}`;
            const open = controller.expanded === rowId;
            return (
              <div key={rowId} className="ledger-entry" data-open={open || undefined}>
                <RowButton className="ledger-row" onClick={() => controller.setExpanded(open ? null : rowId)} aria-expanded={open}>
                  <span className="ledger-time">{timeKey(entry.ts)}</span>
                  <span className="ledger-prompt">{entry.promptExcerpt || entry.threadTitle || t("git.agent-turn")}</span>
                  <span className="ledger-meta">{entry.provider ? providerName(entry.provider) : t("common.agent")}</span>
                  <span className="ledger-meta ledger-files">{filesLabel(entry)}</span>
                  <span className="ledger-cost">{formatCost(entry.usage?.cost)}</span>
                </RowButton>
                {open && (
                  <div className="ledger-detail">
                    <dl>
                      <dt>{t("git.files-label")}</dt><dd>{entry.filesChanged?.join(", ") || "—"}</dd>
                      <dt>{t("git.tools")}</dt>
                      <dd>{entry.tools?.flatMap((tool) => tool.name ? [eventLabel(tool.name)] : []).join(", ") || "—"}</dd>
                    </dl>
                    <Button onClick={() => window.dispatchEvent(new CustomEvent("open-thread", { detail: { threadId: entry.threadId } }))}>
                      {t("action.open-chat")}
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      ))}
    </ScrollArea>
  );
}

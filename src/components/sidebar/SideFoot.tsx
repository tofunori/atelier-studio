// Pied de la colonne : les réglages, et le quota autour de leur roue. Au-dessus,
// les conversions d'articles, seulement quand il y en a.
import { useSyncExternalStore, type CSSProperties } from "react";
import { SettingsIcon } from "lucide-react";
import { articleImportSnapshot, subscribeArticleImport } from "../../lib/articleImports";
import { compactNumber, formatPercent } from "../../lib/formatNumber";
import { t } from "../../lib/i18n";
import { useIntegrations } from "../../lib/integrations";
import { openCodeSummaryOf, readUsageSnapshot, subscribeUsage, worstDetailOf } from "../../lib/usageSummary";
import { LazyBoundary, lazyWithRetry } from "../LazyBoundary";
import { RowButton } from "../ui/RowButton";

const RailActivity = lazyWithRetry(() => import("../RailActivity"));

/** À partir de là, l'anneau change de couleur : il reste peu. */
const NEARLY_SPENT = 85;

export function SideFoot(p: { onSettings: () => void }) {
  const usage = useSyncExternalStore(subscribeUsage, readUsageSnapshot);
  const jobs = useSyncExternalStore(subscribeArticleImport, articleImportSnapshot).jobs.length;
  const ragdocOn = useIntegrations().effective.ragdoc;
  const quota = worstDetailOf(usage);
  const openCode = openCodeSummaryOf(usage);
  const tokens = openCode && `${compactNumber(openCode.tokens)} tok`;
  const tip = [
    t("usage.title"),
    quota && `${quota.name} ${formatPercent(quota.pct)}`,
    tokens && `OpenCode ${tokens}`,
  ].filter(Boolean).join(" · ");
  return (
    <div className="side-foot">
      {ragdocOn && jobs > 0 && (
        <LazyBoundary fallback={null}><RailActivity /></LazyBoundary>
      )}
      <div className="side-item">
        <RowButton className="side-row side-settings" title={t("action.settings")} onClick={p.onSettings}>
          <span className="side-ico" aria-hidden="true">
            {quota && (
              <svg
                className="side-gauge"
                viewBox="0 0 24 24"
                data-low={quota.pct >= NEARLY_SPENT || undefined}
                style={{ "--spent": Math.max(2, Math.min(100, quota.pct)) } as CSSProperties}
              >
                <circle cx="12" cy="12" r="11" pathLength={100} />
                <circle cx="12" cy="12" r="11" pathLength={100} />
              </svg>
            )}
            <SettingsIcon size={quota ? 12 : 16} />
          </span>
          <span className="side-label">{t("action.settings")}</span>
        </RowButton>
        <RowButton className="side-usage" title={tip} aria-label={tip}
          onClick={() => window.dispatchEvent(new CustomEvent("usage-toggle"))}>
          {quota ? formatPercent(quota.pct) : tokens || t("usage.title")}
        </RowButton>
      </div>
    </div>
  );
}

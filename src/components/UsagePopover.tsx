import { useEffect, useState, useSyncExternalStore } from "react";
import { RotateCcwIcon } from "lucide-react";
import { agoText, clockParts, clockText, dateLocale, momentText } from "../lib/dateText";
import { compactNumber, formatCost, formatPercent } from "../lib/formatNumber";
import { t } from "../lib/i18n";
import { modelName } from "../lib/modelCatalog";
import { providerName } from "../lib/providerName";
import { quotaWindows, readUsageSnapshot, subscribeUsage, type ProviderUsage, type QuotaWindow } from "../lib/usageSummary";
import { wsSend } from "../lib/wsBus";
import { Popover, PopoverContent, PopoverTitle } from "./shadcn/popover";
import { Spinner } from "./ui";
import { usageText } from "./usageText";
import "./UsagePopover.css";

const ORDER = ["claude", "codex", "grok", "kimi", "opencode"];

function windowName(minutes: number): string {
  const s = usageText();
  if (minutes >= 10_000 && minutes < 20_000) return s.week;
  return minutes >= 1440 ? s.days(Math.round(minutes / 1440)) : s.hours(Math.round(minutes / 60));
}

/** « 18 h 30 » aujourd'hui, « ven. 09 h 00 » un autre jour. */
function resetText(at: number): string {
  const day = new Date(at);
  return day.toDateString() === new Date().toDateString()
    ? clockText(day)
    : day.toLocaleString(dateLocale(), { weekday: "short", ...clockParts() });
}

/** Une fenêtre du quota : sa durée, ce qui est pris, l'heure de la remise à
 *  zéro. La jauge reste neutre tant que rien ne presse (PRIM-24). */
function QuotaRow({ provider, window: { minutes, percent, resetsAt } }: { provider: string; window: QuotaWindow }) {
  const s = usageText();
  const name = windowName(minutes);
  return (
    <li className="ur-row">
      <span>{name}</span>
      <span className="ur-meter" role="meter" aria-label={`${provider} · ${name}`}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent ?? 0)}
        data-tone={percent == null || percent < 60 ? undefined : percent < 85 ? "warning" : "error"}>
        <i style={{ width: `${Math.min(100, percent ?? 0)}%` }} />
      </span>
      <span className="ur-value">{percent != null && formatPercent(percent)}</span>
      {resetsAt != null && (percent == null
        ? <span className="ur-reset">{s.wasReset}</span>
        : (
          <span className="ur-reset" title={s.resetsAt(momentText(resetsAt))}>
            <RotateCcwIcon size={12} aria-hidden="true" />
            {resetText(resetsAt)}
          </span>
        ))}
    </li>
  );
}

function ProviderCard({ id, usage }: { id: string; usage: ProviderUsage }) {
  const s = usageText();
  const name = providerName(id);
  if (usage?.kind === "tokens") {
    const { input, output, turns, cost, period } = usage.data;
    return (
      <section className="ur-card" aria-label={name}>
        <h3>{name}<span>{period === "7d" ? s.lastWeek : s.today}</span></h3>
        <p>{[
          s.tokens(compactNumber(input + output)),
          s.turns(turns),
          cost ? formatCost(cost) : null,
        ].filter(Boolean).join(" · ")}</p>
      </section>
    );
  }
  if (usage?.kind !== "limits") return null;
  // Codex et Grok ne disent leur quota que pendant un tour : l'âge du relevé
  // compte dès qu'il dépasse le quart d'heure.
  const note = [usage.label, (usage.stale_s ?? 0) > 900 ? s.updated(agoText(Date.now() - usage.stale_s! * 1000)) : null];
  return (
    <section className="ur-card" aria-label={name}>
      <h3>{name}<span>{note.filter(Boolean).join(" · ")}</span></h3>
      <ul>
        {quotaWindows(usage).map((window) => <QuotaRow key={window.minutes} provider={name} window={window} />)}
      </ul>
    </section>
  );
}

export default function UsagePopover({ open, onClose }: { open: boolean; onClose: () => void }) {
  const s = usageText();
  const usage = useSyncExternalStore(subscribeUsage, readUsageSnapshot);
  const [gaveUp, setGaveUp] = useState(false);

  const unknown = usage == null;
  useEffect(() => {
    if (!open || !unknown) return;
    setGaveUp(false);
    wsSend({ type: "getUsage" });
    let tries = 0;
    const timer = setInterval(() => {
      if (++tries > 8) { clearInterval(timer); setGaveUp(true); return; }
      wsSend({ type: "getUsage" });
    }, 1200);
    return () => clearInterval(timer);
  }, [open, unknown]);

  const providers = usage?.providers ?? {};
  const ids = Object.keys(providers).sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  const silent = (id: string) => providers[id]?.kind !== "tokens" && quotaWindows(providers[id]).length === 0;
  const known = ids.filter((id) => !silent(id));
  const models = Object.entries(usage?.models ?? {}).sort((a, b) => b[1].output - a[1].output).slice(0, 6);

  // Ouvert par un événement (« usage-toggle ») : le pied de la colonne, sinon
  // la jauge du rail, sinon son bouton des réglages, dont le menu l'ouvre aussi.
  const anchor = () => document.querySelector<HTMLElement>(".scol-usage, .rail-usage")
    ?? document.querySelector<HTMLElement>(".rail-pinned .rail-btn");

  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        if (next) return;
        // Le bouton du quota ferme déjà ce qu'il a ouvert : laisser passer le
        // clic extérieur fermerait, puis rouvrirait aussitôt.
        if (details.reason === "outside-press" && anchor()?.contains(details.event.target as Node)) return;
        onClose();
      }}
    >
      <PopoverContent plain anchor={anchor} side="top" align="start" sideOffset={8} className="ur-pop">
        <PopoverTitle>{t("usage.title")}</PopoverTitle>
        {known.map((id) => <ProviderCard key={id} id={id} usage={providers[id]} />)}
        {models.length > 0 && (
          <section className="ur-card" aria-label={s.models}>
            <h3>{s.models}<span>{s.output}</span></h3>
            <ul>
              {models.map(([model, { turns, output }]) => (
                <li key={model} className="ur-model">
                  <span title={model}>{modelName(model)}</span>
                  <span>{s.turns(turns)}</span>
                  <span className="ur-value">{compactNumber(output)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {known.length === 0
          ? unknown && !gaveUp
            ? <p className="ur-note"><Spinner size={12} aria-hidden="true" />{t("action.loading")}</p>
            : <p className="ur-note">{s.empty}</p>
          : known.length < ids.length && (
            <p className="ur-note">{s.silent(ids.filter(silent).map(providerName).join(", "))}</p>
          )}
      </PopoverContent>
    </Popover>
  );
}

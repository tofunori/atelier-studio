import { useEffect, useState } from "react";
import { fmtClock } from "../../lib/duration";
import { useChatClockVisible } from "./useStreamVisibility";

/** Chrono qui défile à la seconde, au format unique des durées : commande en
 * cours dans le fil, temps du tour à côté du bouton Arrêter du compositeur.
 * `quiet` : rien avant une seconde, ce qui passe vite ne se chronomètre pas. */
export function LiveClock({ since, className = "turn-activity-elapsed", label, quiet = false }: {
  since: number; className?: string; label?: string; quiet?: boolean;
}) {
  const [, tick] = useState(0);
  const visible = useChatClockVisible();
  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [visible]);
  const elapsed = Math.max(0, Date.now() - since);
  if (quiet && elapsed < 1000) return null;
  const duration = fmtClock(elapsed);
  const aria = label ? `${label} : ${duration}` : undefined;
  return <span className={className} title={aria} aria-label={aria}>{duration}</span>;
}

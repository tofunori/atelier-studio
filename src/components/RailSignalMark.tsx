// Signal d'un chat ou d'un projet : un anneau qui tourne quand un agent
// travaille, un point pour le reste (lib/railSignals). Classes préfixées sig- :
// `.dot.unread` existe déjà ailleurs et repeignait le point.
import type { RailSignal } from "../lib/railSignalLabel";

export function RailSignalMark({ signal }: { signal: RailSignal | null | undefined }) {
  if (!signal) return null;
  if (signal === "run") {
    return (
      <svg className="side-signal sig-run" viewBox="0 0 12 12" aria-hidden="true">
        <circle cx="6" cy="6" r="4.5" className="trk" />
        <circle cx="6" cy="6" r="4.5" className="arc" pathLength={100} />
      </svg>
    );
  }
  return <span className={`side-signal sig-dot sig-${signal}`} aria-hidden="true" />;
}

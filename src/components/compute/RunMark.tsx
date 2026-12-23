// L'état d'un calcul en un cercle de 16 px : pointillé, il attend ; en anneau,
// il tourne et l'arc dit où il en est ; coché, barré ou interrompu, il a fini ;
// avec un point d'exclamation, il attend qu'une personne le regarde.
// Tout est gris, sauf l'échec. Le mot, lui, est écrit dans la rangée : la
// marque est décorative.
import { CircleAlertIcon, CircleCheckIcon, CircleDashedIcon, CircleQuestionMarkIcon, CircleSlashIcon, CircleXIcon } from "lucide-react";
import "./RunMark.css";

export type RunTone = "running" | "queued" | "review" | "done" | "failed" | "stopped" | "unknown";

const STILL = {
  queued: CircleDashedIcon,
  review: CircleAlertIcon,
  done: CircleCheckIcon,
  failed: CircleXIcon,
  stopped: CircleSlashIcon,
  unknown: CircleQuestionMarkIcon,
};

export function RunMark({ tone, part }: {
  tone: RunTone;
  /** Avancement connu, de 0 à 1 ; sans lui, l'anneau porte un point. */
  part?: number | null;
}) {
  if (tone !== "running") {
    const Icon = STILL[tone];
    return <Icon className="run-mark" data-tone={tone} size={16} aria-hidden="true" />;
  }
  return (
    <svg className="run-mark" data-tone={tone} data-icon-stroke="keep" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle className="run-mark-track" cx="8" cy="8" r="6.5" />
      {part == null
        ? <circle className="run-mark-core" cx="8" cy="8" r="2.5" />
        : <circle className="run-mark-arc" cx="8" cy="8" r="6.5" pathLength={100}
            strokeDasharray={`${Math.max(0, Math.min(1, part)) * 100} 100`} transform="rotate(-90 8 8)" />}
    </svg>
  );
}

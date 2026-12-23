// Les temps d'un calcul, dits de la même façon par Calculs et par la vue Slurm.
import { momentText } from "../../lib/dateText";

/** Horodatage du contrat (ISO ou epoch s/ms) → ms, ou null. */
export function toMs(value: string | number | null | undefined): number | null {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? (value < 1e12 ? value * 1_000 : value) : null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatTimestamp(value: string | number | null | undefined) {
  const ms = toMs(value);
  if (ms == null) return "—";
  return momentText(ms);
}

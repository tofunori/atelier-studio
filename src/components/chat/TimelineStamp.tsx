import { type ClockFormat, clockParts, clockText, dateLocale } from "../../lib/dateText";

export function formatStampRange(startMs: number, endMs: number | null,
  fmt?: ClockFormat): string {
  const start = clockText(startMs, fmt);
  if (endMs == null) return start;
  const end = clockText(endMs, fmt);
  return end === start ? start : `${start} → ${end}`;
}

export function TimelineStamp({ startMs, endMs, fmt }:
  { startMs: number; endMs: number | null; fmt?: ClockFormat }) {
  // l'infobulle porte la DATE (fil de plusieurs jours, GAP-30)
  const precise = (ms: number) => new Date(ms).toLocaleString(dateLocale(), {
    weekday: "long", day: "numeric", month: "long", ...clockParts(fmt), second: "2-digit",
  });
  return (
    <span className="timeline-stamp"
      title={endMs != null ? `${precise(startMs)} → ${precise(endMs)}` : precise(startMs)}>
      {formatStampRange(startMs, endMs, fmt)}
    </span>
  );
}

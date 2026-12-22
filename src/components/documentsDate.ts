import { clockText, dayText } from "../lib/dateText";
import { docsText } from "./documents/text";

/** L'heure aujourd'hui (« 18 h 39 »), « hier », sinon « 12 oct. ». */
export function shortDate(ms: number, now = new Date()): string {
  const d = new Date(ms);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff === 0) return clockText(d);
  if (diff === 1) return docsText().yesterday;
  return dayText(d, now);
}

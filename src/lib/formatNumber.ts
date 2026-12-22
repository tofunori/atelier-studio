// Un nombre écrit pour être lu : 61 240 en français, 61,240 en anglais.
import { dateLocale } from "./dateText";

export const formatNumber = (n: number, lang?: string) =>
  n.toLocaleString(lang ? (lang === "en" ? "en-CA" : "fr-CA") : dateLocale());

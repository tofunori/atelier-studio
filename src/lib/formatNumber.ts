// Un nombre écrit pour être lu : 61 240 en français, 61,240 en anglais.
import { getResolvedLanguage } from "./i18n";

export const formatNumber = (n: number, lang: string = getResolvedLanguage()) =>
  n.toLocaleString(lang === "en" ? "en-CA" : "fr-CA");

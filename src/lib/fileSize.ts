// La taille d'un fichier, dite d'une seule façon partout : « 212 Ko » en
// français, “212 KB” en anglais. 1 Ko = 1000 octets, comme le Finder et comme
// Fichiers sous Linux, pour que l'app et le système donnent le même chiffre.
// (La mémoire d'un noyau se compte autrement : voir formatBytes, lib/notebook.)
import { getResolvedLanguage } from "./i18n";

const UNITS = {
  fr: ["octets", "Ko", "Mo", "Go"],
  en: ["bytes", "KB", "MB", "GB"],
} as const;

export function formatFileSize(bytes: number | null | undefined, lang = getResolvedLanguage()): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "";
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < UNITS.fr.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const maximumFractionDigits = unit > 0 && value < 10 ? 1 : 0;
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits }).format(value)} ${UNITS[lang][unit]}`;
}

// Un nombre écrit pour être lu, dans la langue de l'app : 61 240 en français,
// 61,240 en anglais. La même règle pour les grands comptes, les parts et l'argent.
import { dateLocale } from "./dateText";

// Une liste écrit un nombre par rangée, et construire un formateur coûte cher.
const formats = new Map<string, Intl.NumberFormat>();
function format(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale} ${JSON.stringify(options)}`;
  let found = formats.get(key);
  if (!found) formats.set(key, found = new Intl.NumberFormat(locale, options));
  return found;
}

const english = () => dateLocale() === "en-CA";

export const formatNumber = (n: number, lang?: string) =>
  format(lang ? (lang === "en" ? "en-CA" : "fr-CA") : dateLocale(), {}).format(n);

/** Un nombre à virgule, avec au moins `least` et au plus `most` décimales. */
export const formatDecimal = (n: number, least: number, most: number) =>
  format(dateLocale(), { minimumFractionDigits: least, maximumFractionDigits: most }).format(n);

/** Un grand compte en peu de place : « 842 », « 8,2 k », « 128 k », « 1,2 M »
 *  (“8.2k”, “128k”, “1.2M” en anglais). Une décimale, seulement sous cent. */
export function compactNumber(n: number): string {
  if (n < 1000) return formatNumber(Math.round(n));
  // 999 600 se lit « 1 M », pas « 1 000 k ».
  const [unit, sign] = n < 999_500 ? [1000, "k"] : [1_000_000, "M"];
  const value = n / unit;
  return `${formatDecimal(value, 0, value < 99.95 ? 1 : 0)}${english() ? "" : "\u00a0"}${sign}`;
}

/** Une part de cent : « 84 % », “84%”. */
export const formatPercent = (percent: number) =>
  `${Math.round(percent)}${english() ? "" : "\u00a0"}%`;

/** Un coût en dollars américains, comme les fournisseurs les comptent :
 *  « 0,42 $ US », “US$0.42”. */
export const formatCost = (dollars: number, digits = 2) =>
  format(dateLocale(), { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: digits }).format(dollars);

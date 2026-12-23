import { beforeEach, expect, it } from "vitest";
import { compactNumber, formatCost, formatNumber, formatPercent } from "./formatNumber";
import { setLanguage } from "./i18n";

/** Les espaces insécables d’Intl, comparées comme des espaces. */
const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");

beforeEach(() => setLanguage("fr"));

it("écrit un grand compte en court, avec une décimale seulement sous cent", () => {
  expect([842, 1000, 8234, 99_960, 128_400, 999_499, 999_600, 1_240_000, 128_000_000].map((n) => plain(compactNumber(n))))
    .toEqual(["842", "1 k", "8,2 k", "100 k", "128 k", "999 k", "1 M", "1,2 M", "128 M"]);
});

it("écrit une part et un coût comme on les lit", () => {
  expect(plain(formatPercent(83.6))).toBe("84 %");
  expect(plain(formatCost(0.42))).toBe("0,42 $ US");
  expect(plain(formatCost(0.045, 3))).toBe("0,045 $ US");
  expect(plain(formatCost(0.09, 3))).toBe("0,09 $ US");
  expect(plain(formatNumber(61_240))).toBe("61 240");
});

it("suit la langue de l’app", () => {
  setLanguage("en");
  expect([842, 8234, 1_240_000].map(compactNumber)).toEqual(["842", "8.2k", "1.2M"]);
  expect(formatPercent(83.6)).toBe("84%");
  expect(formatCost(0.42)).toBe("US$0.42");
  expect(formatNumber(61_240)).toBe("61,240");
});

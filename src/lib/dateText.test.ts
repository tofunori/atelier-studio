import { afterEach, beforeEach, expect, it } from "vitest";
import { agoText, clockText, dayText } from "./dateText";
import { setLanguage } from "./i18n";

const now = new Date(2026, 11, 22, 15, 30).getTime();
const min = 60_000, h = 60 * min, d = 24 * h;

beforeEach(() => setLanguage("fr"));
afterEach(() => setLanguage("fr"));

it("dit une date passée du plus proche au plus lointain", () => {
  expect(agoText(now - 20_000, now)).toBe("à l’instant");
  expect(agoText(now - 5 * min, now)).toBe("il y a 5 min");
  expect(agoText(now - 3 * h, now)).toBe("il y a 3 h");
  expect(agoText(now - 30 * h, now)).toBe("hier");
  expect(agoText(now - 3 * d, now)).toBe("il y a 3 j");
  expect(agoText(now - 30 * d, now)).toBe("22 nov.");
  expect(agoText(undefined, now)).toBe("");
  expect(agoText("pas une date", now)).toBe("");
});

it("suit la langue de l’app, pas celle du système", () => {
  setLanguage("en");
  expect(agoText(now - 3 * d, now)).toBe("3 d ago");
  expect(dayText(now, now)).toBe("Dec 22");
  expect(clockText(now)).toMatch(/3:30.p\.m\./);
  setLanguage("fr");
  expect(clockText(now)).toMatch(/15.h.30/);
});

it("ajoute l’année quand elle change", () => {
  expect(dayText(new Date(2025, 6, 7), now)).toBe("7 juill. 2025");
});

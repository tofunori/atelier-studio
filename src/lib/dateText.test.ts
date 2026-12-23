import { afterEach, beforeEach, expect, it } from "vitest";
import { ageText, agoText, clockText, dayText, momentText, setClockFormat, soonText } from "./dateText";
import { setLanguage } from "./i18n";

const now = new Date(2026, 11, 22, 15, 30).getTime();
const min = 60_000, h = 60 * min, d = 24 * h;

beforeEach(() => setLanguage("fr"));
afterEach(() => { setLanguage("fr"); setClockFormat("system"); });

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

it("dit un âge en très court au bout d’une rangée", () => {
  const ages = [20_000, 5 * min, 3 * h, 2 * d, 15 * d, 130 * d].map((age) => ageText(now - age, now).replace(/\u202f/g, " "));
  expect(ages).toEqual(["maint.", "5 min", "3 h", "2 j", "2 sem.", "4 mois"]);
  setLanguage("en");
  expect(ageText(now - 2 * d, now).replace(/\u202f/g, " ")).toBe("2 d");
  expect(ageText(null, now)).toBe("");
});

it("dit le temps qu’il reste, jamais moins d’une minute", () => {
  expect(soonText(now + 11.2 * min, now)).toBe("dans 12 min");
  expect(soonText(now - min, now)).toBe("dans 1 min");
  expect(soonText(now + 90 * min, now)).toBe("dans 2 h");
  expect(soonText(now + 3 * d, now)).toBe("dans 3 j");
});

it("suit la langue de l’app, pas celle du système", () => {
  setLanguage("en");
  expect(agoText(now - 3 * d, now)).toBe("3 d ago");
  expect(dayText(now, now)).toBe("Dec 22");
  expect(clockText(now)).toMatch(/^3:30.p\.m\.$/);
  setLanguage("fr");
  expect(clockText(now)).toMatch(/^15.h.30$/);
});

it("le format d’heure des réglages vaut partout, même dans une date complète", () => {
  const morning = new Date(2026, 11, 22, 9, 5);
  expect(clockText(morning)).toMatch(/^09.h.05$/);
  setClockFormat("12h");
  expect(clockText(now)).toMatch(/^3.h.30.p\.m\.$/);
  expect(momentText(morning)).toMatch(/^22 décembre 2026.à.9.h.05.a\.m\.$/);
  setClockFormat("24h");
  setLanguage("en");
  expect(clockText(morning)).toBe("09:05");
  expect(clockText(new Date(2026, 11, 22, 0, 5))).toBe("00:05");
  // une surface peut demander un autre format sans toucher au réglage
  expect(clockText(now, "12h")).toMatch(/^3:30.p\.m\.$/);
  expect(clockText(now)).toBe("15:30");
});

it("ajoute l’année quand elle change", () => {
  expect(dayText(new Date(2025, 6, 7), now)).toBe("7 juill. 2025");
});

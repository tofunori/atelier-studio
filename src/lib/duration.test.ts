import { beforeEach, expect, it } from "vitest";
import { fmtClock, fmtDuration, fmtRunDur, fmtSpan, fmtToolDur } from "./duration";
import { setLanguage } from "./i18n";

const s = 1000, min = 60 * s, h = 60 * min;

beforeEach(() => setLanguage("fr"));

it("un chrono qui défile garde ses secondes jusqu’à l’heure", () => {
  expect(fmtClock(600)).toBe("1 s");
  expect(fmtClock(44 * s)).toBe("44 s");
  expect(fmtClock(3 * min + 47 * s)).toBe("3 min 47 s");
  expect(fmtClock(2 * min)).toBe("2 min");
  expect(fmtClock(h + 5 * min + 12 * s)).toBe("1 h 5 min");
});

it("un appel d’outil va du ms à l’heure", () => {
  expect(fmtToolDur(320)).toBe("320 ms");
  expect(fmtToolDur(1400)).toBe("1,4 s");
  expect(fmtToolDur(12 * s)).toBe("12 s");
  expect(fmtToolDur(59_700)).toBe("1 min");
  expect(fmtToolDur(2 * min + 5 * s)).toBe("2 min 5 s");
  // une heure de départ absente ne donne pas un demi-million d’heures
  expect(fmtToolDur(Date.now())).toBe("> 24 h");
});

it("une cellule de calcul se lit au centième sous dix secondes", () => {
  expect(fmtRunDur(2)).toBe("< 0,01 s");
  expect(fmtRunDur(840)).toBe("0,84 s");
  expect(fmtRunDur(12_400)).toBe("12 s");
  expect(fmtRunDur(125 * s)).toBe("2 min 5 s");
});

it("« depuis » laisse tomber les secondes, un ordre de grandeur n’a qu’une unité", () => {
  expect(fmtDuration(45 * s)).toBe("45 s");
  expect(fmtDuration(5 * min + 40 * s)).toBe("5 min");
  expect(fmtDuration(2 * h + 3 * min)).toBe("2 h 3 min");
  expect([12 * s, 4 * min, 3 * h, 60 * h].map((ms) => fmtSpan(ms).replace("\u202f", " "))).toEqual(["12 s", "4 min", "3 h", "3 j"]);
});

it("la virgule est française, le point anglais", () => {
  setLanguage("en");
  expect(fmtToolDur(1400)).toBe("1.4 s");
  expect(fmtRunDur(840)).toBe("0.84 s");
});

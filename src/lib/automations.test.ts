import { describe, expect, it } from "vitest";

import { keptRrule, rruleFromSchedule, scheduleFromRrule, scheduleReady, type Automation } from "./automations";

const read = (rrule: string, kind: Automation["kind"] = "cron") => scheduleFromRrule(rrule, kind);

describe("la fréquence d'une automatisation", () => {
  it.each([
    ["FREQ=MINUTELY;INTERVAL=30", "heartbeat", { mode: "interval", intervalMinutes: 30 }],
    ["FREQ=HOURLY;INTERVAL=2", "heartbeat", { mode: "interval", intervalMinutes: 120 }],
    ["FREQ=HOURLY;INTERVAL=1;BYMINUTE=0", "cron", { mode: "hourly" }],
    ["FREQ=DAILY", "cron", { mode: "daily", time: "09:00" }],
    ["FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=15", "cron", { mode: "weekdays", time: "08:15" }],
    ["FREQ=WEEKLY;BYDAY=FR,TH,WE,TU,MO;BYHOUR=16", "cron", { mode: "weekdays", time: "16:00" }],
    ["FREQ=WEEKLY;BYDAY=FR,MO,WE;BYHOUR=9;BYMINUTE=0", "cron", { mode: "weekly", days: ["MO", "WE", "FR"], time: "09:00" }],
    ["rrule:freq=weekly;byday=mo;byhour=8;byminute=30", "cron", { mode: "weekly", days: ["MO"], time: "08:30" }],
  ] as const)("lit %s", (rrule, kind, expected) => {
    expect(read(rrule, kind)).toMatchObject(expected);
  });

  // Une règle dite à moitié serait enregistrée à moitié.
  it.each([
    "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;BYHOUR=9",
    "FREQ=WEEKLY;BYHOUR=9",
    "FREQ=DAILY;INTERVAL=3;BYHOUR=9",
    "FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9",
    "FREQ=DAILY;BYMONTH=6;BYHOUR=9",
    "FREQ=HOURLY;BYMINUTE=20",
    "FREQ=HOURLY;INTERVAL=24",
  ])("garde %s telle quelle", (rrule) => {
    const schedule = read(rrule);
    expect(schedule).toMatchObject({ mode: "custom", customRrule: rrule });
    expect(rruleFromSchedule(schedule)).toBe(rrule);
  });

  it("n'oublie aucun jour d'une règle hebdomadaire", () => {
    const schedule = read("FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=9;BYMINUTE=0");
    expect(rruleFromSchedule({ ...schedule, time: "10:05" })).toBe("FREQ=WEEKLY;BYDAY=MO,WE,FR;BYHOUR=10;BYMINUTE=5");
    expect(rruleFromSchedule({ ...schedule, days: ["SU", "TU"] })).toBe("FREQ=WEEKLY;BYDAY=TU,SU;BYHOUR=9;BYMINUTE=0");
  });

  it("garde l'écriture d'origine quand rien n'a changé", () => {
    const original = "FREQ=WEEKLY;BYDAY=FR,MO;BYHOUR=9";
    expect(keptRrule(original, read(original))).toBe(original);
    expect(keptRrule(original, { ...read(original), time: "10:00" })).toBe("FREQ=WEEKLY;BYDAY=MO,FR;BYHOUR=10;BYMINUTE=0");
    expect(keptRrule("RRULE:FREQ=YEARLY", read("RRULE:FREQ=YEARLY"))).toBe("RRULE:FREQ=YEARLY");
    expect(keptRrule(undefined, read("FREQ=DAILY"))).toBe("FREQ=DAILY;BYHOUR=9;BYMINUTE=0");
  });

  it("dit si le formulaire est complet", () => {
    const daily = read("FREQ=DAILY");
    expect(scheduleReady(daily)).toBe(true);
    expect(scheduleReady({ ...daily, time: "" })).toBe(false);
    expect(scheduleReady({ ...daily, mode: "weekly", days: [] })).toBe(false);
    expect(scheduleReady({ ...daily, mode: "interval", intervalMinutes: Number.NaN })).toBe(false);
    expect(scheduleReady({ ...daily, mode: "interval", intervalMinutes: 1000 })).toBe(false);
    expect(scheduleReady({ ...daily, mode: "custom", customRrule: " " })).toBe(false);
    expect(scheduleReady({ ...daily, mode: "custom", customRrule: "FREQ=MONTHLY" })).toBe(true);
  });
});

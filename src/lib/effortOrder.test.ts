import { describe, it, expect } from "vitest";
import { effortLevelsFor, effortName, sortEffortLevels } from "./effortOrder";

describe("effortName", () => {
  it("donne le nom que les CLI affichent, et garde un palier inconnu tel quel", () => {
    expect(["low", "xhigh", "ultracode", "none"].map(effortName)).toEqual(["Low", "Extra High", "Ultracode", "Off"]);
    expect(effortName("turbo")).toBe("turbo");
  });
});

describe("sortEffortLevels", () => {
  it("redresse une liste annoncée du plus fort au plus faible (cas Grok)", () => {
    // le CLI Grok annonce ses efforts décroissants ; le slider plaçait donc
    // « Extra High » en deuxième position alors que le libellé disait vrai
    expect(sortEffortLevels(["max", "xhigh", "high", "medium", "low"])).toEqual([
      "low", "medium", "high", "xhigh", "max",
    ]);
  });

  it("place xhigh au bout intelligent sur le vrai catalogue Grok", () => {
    // ordre réellement annoncé par l'ACP Grok, repris du fixture de
    // rust/crates/atelier-providers/src/grok.rs : ["xhigh","high","medium","low"],
    // précédé de "" (Auto) par levelsFor
    expect(sortEffortLevels(["", "xhigh", "high", "medium", "low"])).toEqual([
      "", "low", "medium", "high", "xhigh",
    ]);
  });

  it("laisse une liste déjà croissante inchangée", () => {
    const levels = ["", "none", "minimal", "low", "medium", "high", "xhigh", "max"];
    expect(sortEffortLevels(levels)).toEqual(levels);
  });

  it("range ultracode après max, au bout intelligent de l'échelle Claude", () => {
    // catalogue réel de rust/crates/atelier-providers/src/claude.rs, précédé
    // de "" (Auto) par levelsFor. Sans rang explicite, ultracode tombait dans
    // les inconnus (rang 90) : la place était bonne par accident, pas par
    // contrat — et un second palier inconnu l'aurait doublé.
    expect(sortEffortLevels(["", "low", "medium", "high", "xhigh", "max", "ultracode"])).toEqual([
      "", "low", "medium", "high", "xhigh", "max", "ultracode",
    ]);
    expect(sortEffortLevels(["ultracode", "max", "low"])).toEqual(["low", "max", "ultracode"]);
  });

  it("garde Auto en tête quel que soit l'ordre annoncé", () => {
    expect(sortEffortLevels(["high", "", "low"])).toEqual(["", "low", "high"]);
  });

  it("garde l'échelle off/on monotone (Kimi)", () => {
    expect(sortEffortLevels(["on", "off"])).toEqual(["off", "on"]);
  });

  it("range les niveaux inconnus après les connus, dans leur ordre d'origine", () => {
    expect(sortEffortLevels(["turbo", "max", "ludicrous", "low"])).toEqual([
      "low", "max", "turbo", "ludicrous",
    ]);
  });

  it("ne perd ni ne duplique aucun niveau", () => {
    const levels = ["max", "xhigh", "high", "medium", "low", "minimal", ""];
    const sorted = sortEffortLevels(levels);
    expect(sorted).toHaveLength(levels.length);
    expect([...sorted].sort()).toEqual([...levels].sort());
  });
});

describe("effortLevelsFor", () => {
  it("propose Auto puis les paliers de l'agent, sauf chez Grok qui en exige un", () => {
    const info = { kind: "cli" as const, efforts: ["high", "low"] };
    expect(effortLevelsFor(info, "codex", "m")).toEqual(["", "low", "high"]);
    expect(effortLevelsFor(info, "grok", "m")).toEqual(["low", "high"]);
  });

  it("suit ce que l'agent annonce pour CE modèle", () => {
    const info = { kind: "cli" as const, efforts: ["low"], modelReasoning: { k2: { supported_efforts: ["on", "off"] } } };
    expect(effortLevelsFor(info, "kimi", "k2")).toEqual(["", "off", "on"]);
    expect(effortLevelsFor(info, "kimi", "autre")).toEqual(["", "low"]);
  });

  it("chez un fournisseur par API, ajoute l'arrêt du raisonnement sauf s'il est obligatoire", () => {
    const info = { kind: "api" as const, efforts: [], modelReasoning: {
      libre: { supported_efforts: ["high", "low", "inventé"] },
      oblige: { supported_efforts: ["high", "low"], mandatory: true },
    } };
    expect(effortLevelsFor(info, "zai", "libre")).toEqual(["", "none", "low", "high"]);
    expect(effortLevelsFor(info, "zai", "oblige")).toEqual(["", "low", "high"]);
    expect(effortLevelsFor(info, "zai", "sans-detail")).toEqual(["", "none", "minimal", "low", "medium", "high", "xhigh", "max"]);
  });

  it("ne promet rien avant la détection", () => {
    expect(effortLevelsFor(undefined, "codex", "m")).toEqual([""]);
  });
});

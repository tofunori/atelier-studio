import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadRecents, recentTitle, saveRecent } from "./quickAskRecents";
import type { QaMsg } from "./quickAskTurn";

const talk = (text: string, answer = "Réponse."): QaMsg[] => [
  { role: "user", text }, { role: "assistant", text: answer },
];

beforeEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});

describe("questions récentes", () => {
  it("met la dernière en tête et en garde vingt", () => {
    for (let at = 1; at <= 23; at += 1) saveRecent(`q${at}`, talk(`Question ${at}`));
    const recents = loadRecents();
    expect(recents).toHaveLength(20);
    expect(recentTitle(recents[0])).toBe("Question 23");
    expect(recentTitle(recents[19])).toBe("Question 4");
  });

  it("n'archive pas une question sans réponse", () => {
    saveRecent("q", [{ role: "user", text: "pourquoi ?" }]);
    saveRecent("q", [{ role: "user", text: "pourquoi ?" }, { role: "assistant", text: "", stopped: true }]);
    expect(loadRecents()).toEqual([]);
  });

  it("rouvrir une conversation sans la reprendre ne la déplace pas", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    saveRecent("a", talk("Première"));
    saveRecent("b", talk("Seconde"));
    vi.setSystemTime(9_000);
    saveRecent("a", talk("Première"));
    expect(loadRecents().map(({ qaId, ts }) => [qaId, ts])).toEqual([["b", 1_000], ["a", 1_000]]);
    saveRecent("a", [...talk("Première"), ...talk("La suite")]);
    expect(loadRecents().map(({ qaId, ts }) => [qaId, ts])).toEqual([["a", 9_000], ["b", 1_000]]);
  });

  it("laisse les images, trop lourdes, et ferme une réponse coupée par la fermeture", () => {
    saveRecent("q", [
      { role: "user", text: "et ceci ?", images: ["data:image/png;base64,AAAA"] },
      { role: "assistant", text: "On y voit", streaming: true },
    ]);
    expect(loadRecents()[0].msgs).toEqual([
      { role: "user", text: "et ceci ?" },
      { role: "assistant", text: "On y voit", stopped: true },
    ]);
  });

  it("survit à un stockage abîmé", () => {
    localStorage.setItem("atelier-studio.qaRecents", "{pas du json");
    expect(loadRecents()).toEqual([]);
    localStorage.setItem("atelier-studio.qaRecents", '[null,{"qaId":"x"},{"qaId":"y","ts":1,"msgs":[]}]');
    expect(loadRecents().map((recent) => recent.qaId)).toEqual(["y"]);
  });
});

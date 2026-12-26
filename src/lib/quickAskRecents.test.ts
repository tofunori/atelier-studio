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
    expect(saveRecent("a", talk("Question"))).toBe("unavailable");
    expect(localStorage.getItem("atelier-studio.qaRecents")).toBe("{pas du json");
    localStorage.setItem("atelier-studio.qaRecents", '[null,{"qaId":"x"},{"qaId":"y","ts":1,"msgs":[]}]');
    expect(loadRecents().map((recent) => recent.qaId)).toEqual(["y"]);
  });

  it("complète une réponse interrompue sans remplacer une réponse plus récente", () => {
    const partial = talk("Question", "Le début");
    partial[1].streaming = true;
    expect(saveRecent("a", partial)).toBe("ok");
    const complete = talk("Question", "La réponse entière");
    expect(saveRecent("a", complete)).toBe("ok");
    expect(saveRecent("a", partial)).toBe("conflict");
    expect(loadRecents()[0].msgs).toEqual(complete);
    const next = [...complete, ...talk("Et ensuite ?")];
    expect(saveRecent("a", next)).toBe("ok");
    expect(saveRecent("a", complete)).toBe("conflict");
    expect(saveRecent("a", [...complete, ...talk("Autre suite")])).toBe("conflict");
    expect(loadRecents()[0].msgs).toEqual(next);
  });

  it("garde la citation sans recopier le message d’origine", () => {
    const msgs = talk("Question");
    msgs[0].context = { selection: "extrait", message: "source volumineuse" };
    expect(saveRecent("a", msgs)).toBe("ok");
    expect(loadRecents()[0].msgs[0].context).toEqual({ selection: "extrait" });
    expect(msgs[0].context.message).toBe("source volumineuse");
  });

  it("laisse tous les anciens échanges intacts si le stockage est plein", () => {
    saveRecent("a", talk("Ancienne"));
    const before = localStorage.getItem("atelier-studio.qaRecents");
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Quota", "QuotaExceededError");
    });
    try {
      expect(saveRecent("b", talk("Nouvelle"))).toBe("unavailable");
      expect(localStorage.getItem("atelier-studio.qaRecents")).toBe(before);
    } finally {
      write.mockRestore();
    }
  });
});

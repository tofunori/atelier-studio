import { beforeEach, describe, expect, it } from "vitest";
import { setLanguage, t } from "./i18n";
import { applyQaEvent, isQaError, qaErrorText, qaFailureMessage, type QaEvent, type QaMsg } from "./quickAskTurn";

const question: QaMsg = { role: "user", text: "pourquoi ?" };
const play = (...events: QaEvent[]) => events.reduce(applyQaEvent, [question]);

beforeEach(() => setLanguage("fr"));

describe("applyQaEvent", () => {
  it("écrit la réponse au fil des morceaux, puis la remplace par le texte final", () => {
    expect(play({ kind: "delta", text: "par" }, { kind: "delta", text: "ce que" })).toEqual([
      question, { role: "assistant", text: "parce que", streaming: true },
    ]);
    expect(play({ kind: "delta", text: "par" }, { kind: "stream_set", text: "Parce" }, { kind: "text", text: "Parce que." })).toEqual([
      question, { role: "assistant", text: "Parce que." },
    ]);
  });

  it("garde deux textes d'un même tour l'un sous l'autre", () => {
    const list = play({ kind: "text", text: "Je regarde." }, { kind: "delta", text: "Voilà" }, { kind: "done", ok: true });
    expect(list.map((msg) => msg.text)).toEqual(["pourquoi ?", "Je regarde.", "Voilà"]);
    expect(list.some((msg) => msg.streaming)).toBe(false);
  });

  it("une erreur garde ce qui était déjà écrit", () => {
    const list = play({ kind: "delta", text: "Parce" }, { kind: "error", message: "réseau coupé" });
    expect(list.slice(1)).toEqual([
      { role: "assistant", text: "Parce", streaming: false },
      { role: "assistant", text: "réseau coupé", error: true },
    ]);
  });

  it("un tour qui échoue en silence dit quand même pourquoi, une seule fois", () => {
    expect(play({ kind: "done", ok: false, result: "clé refusée" })[1]).toEqual({ role: "assistant", text: "clé refusée", error: true });
    expect(play({ kind: "error", message: "clé refusée" }, { kind: "done", ok: false })).toHaveLength(2);
  });

  it("un arrêt garde la réponse coupée, ou le dit s'il n'y en a pas", () => {
    expect(play({ kind: "delta", text: "Le début" }, { kind: "done", ok: true, stopped: true })[1])
      .toEqual({ role: "assistant", text: "Le début", streaming: false, stopped: true });
    expect(play({ kind: "done", ok: true, stopped: true })[1]).toEqual({ role: "assistant", text: "", stopped: true });
  });

  it("laisse passer ce qu'il ne montre pas", () => {
    const before = [question];
    expect(applyQaEvent(before, { kind: "other" })).toBe(before);
  });
});

describe("échec d'un tour", () => {
  it("lit le message enfoui dans le JSON d'un agent", () => {
    expect(qaFailureMessage('{"error":{"message":"modèle inconnu"}}')).toBe("modèle inconnu");
    expect(qaFailureMessage("texte brut")).toBe("texte brut");
    expect(qaFailureMessage('{"autre":1}')).toBe('{"autre":1}');
    expect(qaFailureMessage(undefined)).toBe(t("qa.turn-failed"));
  });

  it("reconnaît l'erreur d'un ancien récent à son préfixe", () => {
    const old: QaMsg = { role: "assistant", text: "⚠ limite atteinte" };
    expect(isQaError(old)).toBe(true);
    expect(qaErrorText(old)).toBe("limite atteinte");
    expect(isQaError({ role: "assistant", text: "Attention : ⚠" })).toBe(false);
  });
});

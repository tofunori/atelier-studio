import { beforeAll, describe, expect, it } from "vitest";
import { setLanguage, t } from "../i18n";
import type { AgentEvent } from "../ws";
import { failureText, isStoppedTerminal, needsLogin, stoppedAfterMs, type TurnEnd } from "./turnEnd";

beforeAll(() => setLanguage("fr"));

const done = (over: Partial<Extract<TurnEnd, { kind: "done" }>> = {}): TurnEnd => ({ kind: "done", ok: true, result: "", ...over });
const error = (message: string, over: Partial<Extract<TurnEnd, { kind: "error" }>> = {}): TurnEnd => ({ kind: "error", message, ...over });

describe("la fin d'un tour", () => {
  it("le serveur dit si l'arrêt était demandé, son texte ne compte plus", () => {
    expect(isStoppedTerminal(error("interrupted", { stopped: false }))).toBe(false);
    expect(isStoppedTerminal(done({ ok: false, result: "La moitié d'une réponse", stopped: true }))).toBe(true);
    expect(failureText(done({ ok: false, result: "La moitié d'une réponse", stopped: true }))).toBeNull();
  });

  it("les journaux d'avant : un Stop se reconnaît à son texte entier, une panne reste une panne", () => {
    for (const stopped of [
      done({ ok: false, status: "cancelled" }), done({ ok: false, result: "interrupted by user" }),
      error("[Request interrupted by user for tool use]"), error("tour interrompu"),
      error("annulation demandée — arrêt non confirmé"),
    ]) expect(failureText(stopped)).toBeNull();
    for (const failed of ["CLI muet depuis 10 min, tour interrompu", "Connexion interrompue", "stop_sequence inconnue"]) {
      expect(failureText(error(failed))).toBe(failed);
    }
  });

  it("un échec a toujours une phrase, même sans texte", () => {
    expect(failureText(done())).toBeNull();
    expect(failureText(done({ ok: false, result: " Quota épuisé. " }))).toBe("Quota épuisé.");
    expect(failureText(done({ ok: false }))).toBe(t("chat.turn-failed"));
    expect(failureText(error("Atelier s'est arrêté…", { cause: "app_closed" }))).toBe(t("chat.turn-cut"));
  });

  it("ne propose de se reconnecter que pour un compte", () => {
    for (const text of ["Not logged in · Please run /login", "Invalid API key", "OAuth token has expired", "Authentication failed", "401 Unauthorized"]) {
      expect(needsLogin(text)).toBe(true);
    }
    for (const text of ["Author not found in refs.bib", "Le fichier authors.csv est vide", "Usage limit reached"]) {
      expect(needsLogin(text)).toBe(false);
    }
  });
});

describe("le temps d'une réponse arrêtée", () => {
  const ask = (ts?: number) => ({ kind: "user", text: "Trace.", ts }) as AgentEvent;
  const said = { kind: "text", text: "Je lis.", ts: 2_000 } as AgentEvent;
  const stop = done({ ok: false, stopped: true, ts: 13_000 });

  it("compte depuis la question, pas depuis un message ajouté en cours de route", () => {
    expect(stoppedAfterMs([ask(1_000), said, ask(9_000), stop], 3)).toBe(12_000);
  });

  it("ne remonte pas à la réponse d'avant", () => {
    expect(stoppedAfterMs([ask(1_000), done({ ts: 4_000 }), ask(10_000), said, stop], 4)).toBe(3_000);
  });

  it("ne dit rien d'une réponse réussie, en échec, ou sans heures", () => {
    expect(stoppedAfterMs([ask(1_000), done({ ts: 5_000 })], 1)).toBeNull();
    expect(stoppedAfterMs([ask(1_000), error("Quota épuisé.", { ts: 5_000 })], 1)).toBeNull();
    expect(stoppedAfterMs([ask(), stop], 1)).toBeNull();
    expect(stoppedAfterMs([ask(1_000), done({ ok: false, stopped: true })], 1)).toBeNull();
    expect(stoppedAfterMs([ask(1_000), said], 1)).toBeNull();
  });
});

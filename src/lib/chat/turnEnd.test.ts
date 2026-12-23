import { beforeAll, describe, expect, it } from "vitest";
import { setLanguage, t } from "../i18n";
import { failureText, isStoppedTerminal, needsLogin, type TurnEnd } from "./turnEnd";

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

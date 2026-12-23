// Formulaire d'un fournisseur par API : ce qu'il envoie, et quand il se ferme.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { renderUi, resetTestState } from "../../../test/render";
import { FakeWS } from "../../../test/fixtures/sidecar";
import { setLanguage, t } from "../../../lib/i18n";
import type { ApiProviderRow } from "../shared";
import { ApiProviderForm } from "./ApiProviderForm";

beforeEach(() => { resetTestState(); setLanguage("fr"); FakeWS.reset(); });
afterEach(cleanup);

const SAVED: ApiProviderRow = {
  id: "exemple", label: "Exemple", baseURL: "https://exemple.test/v1", protocol: "openai",
  models: ["m1"], defaultModel: "m1", keySet: true, keyMissing: false, modelReasoning: { m1: { supported_efforts: ["low"] } },
};

function open(provider: ApiProviderRow | null) {
  const ws = new FakeWS("ws://fixture-api") as FakeWS & WebSocket;
  ws.readyState = 1;
  const onClose = vi.fn();
  renderUi(<ApiProviderForm ws={ws} provider={provider} onClose={onClose} />);
  return {
    onClose,
    last: () => JSON.parse(ws.sent[ws.sent.length - 1]),
    answer: (message: unknown) => act(() => ws.emit(message)),
  };
}
const field = (key: "name" | "url" | "key" | "models") =>
  screen.getByLabelText(t(`settings.api-${key}`), { selector: "input" });
const type = (key: Parameters<typeof field>[0], value: string) => fireEvent.change(field(key), { target: { value } });
const button = (key: "action.save" | "settings.api-detect") => screen.getByRole("button", { name: t(key) });

describe("ApiProviderForm", () => {
  it("un nouveau fournisseur part sans identifiant, une fois complet, et se ferme une fois enregistré", () => {
    const { onClose, last, answer } = open(null);
    expect(button("action.save")).toBeDisabled();
    type("name", " Exemple ");
    type("url", "https://exemple.test/v1");
    expect(button("action.save")).toBeDisabled();
    type("models", "m1, m2 , m1,");
    type("key", "secret");
    fireEvent.click(button("action.save"));
    expect(last()).toEqual({
      type: "saveApiProvider",
      provider: {
        id: "", label: "Exemple", baseURL: "https://exemple.test/v1", protocol: "openai",
        apiKey: "secret", models: ["m1", "m2"],
      },
    });
    expect(onClose).not.toHaveBeenCalled();
    answer({ type: "apiProviders", providers: [] });
    expect(onClose).toHaveBeenCalled();
  });

  it("une modification garde l'identifiant, ce qu'on sait des modèles, et la clé si elle n'est pas retapée", () => {
    const { last } = open(SAVED);
    expect(field("key")).toHaveAttribute("placeholder", t("settings.api-key-ph"));
    type("models", "m1, m2");
    fireEvent.click(button("action.save"));
    expect(last().provider).toEqual({
      id: "exemple", label: "Exemple", baseURL: "https://exemple.test/v1", protocol: "openai",
      models: [{ id: "m1", reasoning: { supported_efforts: ["low"] } }, "m2"],
    });
  });

  it("les modèles détectés se cochent, et gardent leurs paliers de raisonnement", () => {
    const { last, answer } = open(null);
    type("name", "Exemple");
    type("url", "https://exemple.test/v1");
    fireEvent.click(button("settings.api-detect"));
    expect(last()).toEqual({
      type: "listApiModels", provider: { id: "", baseURL: "https://exemple.test/v1", protocol: "openai" },
    });
    answer({ type: "apiModels", models: [{ id: "petit" }, { id: "grand", reasoning: { supported_efforts: ["high"] } }] });
    fireEvent.click(screen.getByRole("checkbox", { name: "grand" }));
    expect(field("models")).toHaveValue("grand");
    fireEvent.click(button("action.save"));
    expect(last().provider.models).toEqual([{ id: "grand", reasoning: { supported_efforts: ["high"] } }]);
  });

  it("une détection qui échoue dit pourquoi", () => {
    const { answer } = open(null);
    type("url", "https://exemple.test/v1");
    fireEvent.click(button("settings.api-detect"));
    answer({ type: "apiModels", models: null, reason: "bad-key", error: "HTTP 401 Unauthorized" });
    expect(screen.getByRole("alert")).toHaveTextContent(t("settings.api-detect-bad-key"));
    // Une réponse sans raison connue garde le détail du serveur.
    fireEvent.click(button("settings.api-detect"));
    expect(screen.queryByRole("alert")).toBeNull();
    answer({ type: "apiModels", models: null, reason: "refused", error: "HTTP 500" });
    expect(screen.getByRole("alert")).toHaveTextContent("HTTP 500");
  });

  it("un refus se lit sur place et garde la saisie", () => {
    const { onClose, answer } = open(SAVED);
    fireEvent.click(button("action.save"));
    answer({ type: "error", message: "fichier illisible" });
    expect(screen.getByRole("alert")).toHaveTextContent("fichier illisible");
    expect(field("name")).toHaveValue("Exemple");
    expect(button("action.save")).toBeEnabled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

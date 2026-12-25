import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { renderUi } from "../../../test/render";
import { setLanguage } from "../../../lib/i18n";
import { receivesOnOpen } from "../../../lib/githubSync";
import { searchSettings } from "../search";
import { GitHubGroup } from "./GitHubGroup";

const sent = vi.hoisted(() => [] as any[]);
vi.mock("../../../lib/wsBus", () => ({ wsSend: (msg: unknown) => { sent.push(msg); return true; } }));

beforeEach(() => { setLanguage("fr"); sent.length = 0; });
afterEach(() => { cleanup(); localStorage.clear(); });

const status = (body: object, action = "status") => act(() => {
  const { requestId } = sent.filter((msg) => msg.action === action).pop();
  window.dispatchEvent(new CustomEvent("github-event", { detail: { event: "status", requestId, error: null, canLink: true, folder: "/p", ...body } }));
});
const account = (source: string) => ({ account: { login: "moi", name: "Moi", source, kept: true } });

it("relie et délie le compte, sans fenêtre du trousseau à l'ouverture des réglages", async () => {
  const onSaved = vi.fn();
  renderUi(<GitHubGroup connected onSaved={onSaved} />);
  expect(sent[0].ask).toBeUndefined();
  status({ account: null });
  expect(screen.getByText("Aucun compte relié")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Relier" }));
  await screen.findByText("Relier ton compte GitHub");
  status(account("atelier"), "link");
  expect(screen.getByText("moi")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Délier" }));
  expect(sent.pop()).toMatchObject({ type: "github", action: "unlink" });
  expect(onSaved).toHaveBeenCalledTimes(2);
});

it("un compte de gh se règle dans gh ; hors ligne, on ne propose pas de relier de nouveau", () => {
  renderUi(<GitHubGroup connected onSaved={() => {}} />);
  status(account("gh"));
  expect(screen.getByText("moi, connecté par gh")).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
  status({ account: null, error: { code: "offline", detail: "" } });
  expect(screen.getByText("GitHub est injoignable. Vérifie ta connexion.")).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
});

it("coupe la réception à l'ouverture, et se trouve par la recherche", () => {
  renderUi(<GitHubGroup connected={false} onSaved={() => {}} />);
  expect(sent).toEqual([]);
  fireEvent.click(screen.getByRole("switch", { name: "Recevoir à l’ouverture d’un projet" }));
  expect(receivesOnOpen()).toBe(false);
  expect(searchSettings("github")).toEqual([expect.objectContaining({ section: "general", target: "group:GitHub" })]);
});

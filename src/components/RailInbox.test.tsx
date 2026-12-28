import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { dismissArticleImport } from "../lib/articleImports";
import { setLanguage } from "../lib/i18n";
import { resetIntegrationsForTests, setIntegrationsForTests } from "../lib/integrations";
import { makeThread } from "../test/fixtures";
import { renderUi, resetTestState } from "../test/render";
import RailInbox, { type RailInboxProps } from "./RailInbox";

const articles: { jobs: unknown[] } = { jobs: [] };
vi.mock("../lib/articleImports", () => ({
  articleImportSnapshot: () => articles,
  subscribeArticleImport: () => () => {},
  openArticleDialog: vi.fn(),
  dismissArticleImport: vi.fn(),
  fileName: (path: string) => path.split("/").pop(),
}));

beforeEach(() => {
  resetTestState();
  setLanguage("fr");
  articles.jobs = [];
  setIntegrationsForTests({ ragdoc: true });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); resetIntegrationsForTests(); });

function box(over: Partial<RailInboxProps> = {}) {
  const props: RailInboxProps = {
    signals: { a: "wait", b: "unread" },
    threads: [
      makeThread({ id: "a", title: "Calibration", status: "running" }),
      makeThread({ id: "b", title: "Chapitre 2", status: "done" }),
    ],
    attention: { a: { pending: { reason: "permission", label: "Bash", at: null }, failed: false } },
    unread: new Set(["b"]),
    activeId: null,
    onOpen: vi.fn(),
    onMarkAllRead: vi.fn(),
    ...over,
  };
  renderUi(<RailInbox {...props} />);
  return props;
}

it("compte ce qui demande un geste, le groupe, et ouvre le chat visé", async () => {
  const { onOpen } = box();
  const row = screen.getByRole("button", { name: "À traiter : 2 éléments" });
  expect(row.querySelector(".side-count[data-waiting]")).toHaveTextContent("2");
  expect(row.querySelector(".side-badge")).toHaveTextContent("2");
  fireEvent.click(row);
  expect(await screen.findByRole("group", { name: "Attend ta réponse" })).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "Terminé" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Autorisation : Bash/ }));
  expect(onOpen).toHaveBeenCalledWith("a");
});

it("« Tout marquer comme lu » vide le non-lu et oublie les conversions échouées", async () => {
  articles.jobs = [{ requestId: "r9", path: "/tmp/smith.pdf", phase: "error", message: "quota" }];
  const { onMarkAllRead } = box({ signals: { b: "unread" }, attention: {} });
  fireEvent.click(screen.getByRole("button", { name: "À traiter : 2 éléments" }));
  expect(await screen.findByRole("group", { name: "Échecs" })).toHaveTextContent("smith.pdf");
  fireEvent.click(screen.getByRole("button", { name: "Tout marquer comme lu" }));
  expect(onMarkAllRead).toHaveBeenCalledTimes(1);
  expect(dismissArticleImport).toHaveBeenCalledWith("r9");
});

it("un agent au travail ne demande rien : la boîte est vide et le dit", async () => {
  box({ signals: { a: "run" }, attention: {}, unread: new Set() });
  const row = screen.getByRole("button", { name: "À traiter : rien en attente" });
  expect(row.querySelector(".side-count, .side-badge")).toBeNull();
  fireEvent.click(row);
  expect(await screen.findByText("Rien ne t’attend.")).toBeInTheDocument();
});

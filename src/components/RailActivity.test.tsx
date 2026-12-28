import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { openArticleDialog } from "../lib/articleImports";
import { setLanguage } from "../lib/i18n";
import { renderUi, resetTestState } from "../test/render";
import RailActivity, { DONE_LINGER_MS, MAX_PASTILLES } from "./RailActivity";

const articles: { jobs: unknown[] } = { jobs: [] };
vi.mock("../lib/articleImports", () => ({
  articleImportSnapshot: () => articles,
  subscribeArticleImport: () => () => {},
  openArticleDialog: vi.fn(),
  fileName: (path: string) => path.split("/").pop(),
  stageLabel: (job: { stageSeconds?: number }) =>
    job.stageSeconds ? `conversion chez MinerU · ${job.stageSeconds} s` : "conversion d’article",
}));

const job = (requestId: string, name: string, phase: string, rest = {}) => ({ requestId, path: `/tmp/${name}.pdf`, phase, message: null, ...rest });
const marks = () => [...document.querySelectorAll<HTMLElement>(".rail-act")];

beforeEach(() => { resetTestState(); setLanguage("fr"); });
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });

it("montre ce qui tourne, attend ou a échoué ; ni la file ni les doublons", () => {
  articles.jobs = [
    job("r1", "aoki-2011", "converting", { stageSeconds: 42 }),
    job("r2", "warren-1982", "ready"),
    job("r3", "muff", "error"),
    job("r4", "file", "queued"),
    job("r5", "double", "duplicate"),
  ];
  renderUi(<RailActivity />);
  expect(marks().map((mark) => [mark.title, mark.dataset.state])).toEqual([
    ["aoki-2011.pdf · conversion chez MinerU · 42 s", "running"],
    ["warren-1982.pdf · à vérifier", "review"],
    ["muff.pdf · échec : clique pour voir", "failed"],
  ]);
  fireEvent.click(marks()[2]);
  expect(openArticleDialog).toHaveBeenCalledWith("r3");
});

it("une réussite s'efface toute seule, et la zone avec elle", () => {
  vi.useFakeTimers();
  articles.jobs = [job("r1", "aoki-2011", "done", { doneAt: Date.now() })];
  renderUi(<RailActivity />);
  expect(marks()).toHaveLength(1);
  act(() => { vi.advanceTimersByTime(DONE_LINGER_MS + 1000); });
  expect(document.querySelector(".rail-activity")).toBeNull();
});

it("au-delà de cinq, le reste tient dans un menu", async () => {
  articles.jobs = Array.from({ length: MAX_PASTILLES + 2 }, (_, i) => job(`r${i}`, `article-${i}`, "converting"));
  renderUi(<RailActivity />);
  expect(marks()).toHaveLength(MAX_PASTILLES);
  fireEvent.click(screen.getByRole("button", { name: "+2" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /article-6\.pdf/ }));
  expect(openArticleDialog).toHaveBeenCalledWith("r6");
});

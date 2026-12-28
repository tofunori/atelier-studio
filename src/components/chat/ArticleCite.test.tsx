// Les noms d'une réponse deviennent des liens quand la bibliothèque a l'article.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { relaySidecarMessage } from "../../lib/sidecarRelays";
import { resumeCitedArticles } from "../../lib/citedArticles";
import { MD_COMPONENTS, MdBody, useMdPlugins } from "./md";
import { MdThreadContext } from "./mdThread";
import { PassageCard } from "./PassageCard";

const send = vi.fn((_message: unknown) => true);
vi.mock("../../lib/wsBus", () => ({ wsSend: (message: unknown) => send(message) }));

const KNAP = { key: "KNAP1999", title: "Narrowband to <i>broadband</i> albedo", authors: ["Knap", "Brock", "Oerlemans", "Willis"], year: "1999", source: "Int. J. Remote Sens." };
const answer = (cites: object) => act(() => void relaySidecarMessage({ type: "zoteroCites", cites }));
const flush = () => act(() => void vi.advanceTimersByTime(50));

function Answer({ text, streaming = false, thread = "t1" }: { text: string; streaming?: boolean; thread?: string | null }) {
  const plugins = useMdPlugins();
  return (
    <MdThreadContext.Provider value={thread}>
      <MdBody text={text} streaming={streaming} components={MD_COMPONENTS} remarkPlugins={plugins.remark} rehypePlugins={plugins.rehype} />
    </MdThreadContext.Provider>
  );
}

beforeEach(() => { vi.useFakeTimers(); send.mockReset().mockReturnValue(true); });
afterEach(() => { if (vi.isFakeTimers()) vi.runAllTimers(); cleanup(); vi.useRealTimers(); });

it("une seule demande par rendu ; le lien ouvre l'article, le reste demeure du texte", () => {
  const { container } = render(<Answer text={"Selon Knap et al. (1999), oui.\n\nPas pour Inconnu (2001)."} />);
  const before = container.textContent;
  flush();
  expect(send.mock.calls).toEqual([[{ type: "zoteroCites", refs: expect.arrayContaining(["Selon Knap et al. (1999)", "Knap et al. (1999)", "Inconnu (2001)"]) }]]);
  expect(screen.queryByRole("link")).toBeNull();
  answer({ "Knap et al. (1999)": KNAP, "Selon Knap et al. (1999)": null, "Inconnu (2001)": null });
  const opened = vi.fn();
  window.addEventListener("chat-open-zotero-passage", opened);
  fireEvent.click(screen.getByRole("link", { name: "Knap et al. (1999)" }));
  window.removeEventListener("chat-open-zotero-passage", opened);
  expect(opened.mock.calls[0][0].detail).toMatchObject({ kind: "zotero", key: "KNAP1999", quote: "" });
  expect(screen.getAllByRole("link")).toHaveLength(1);
  expect(container.textContent).toBe(before);
});

it("le mot d'avant rejoint le lien quand il est du nom", () => {
  render(<Answer text="Garcia Hernandez (2010) le montre." />);
  answer({ "Garcia Hernandez (2010)": { ...KNAP, key: "GARCIA10" }, "Hernandez (2010)": null });
  expect(screen.getByRole("link", { name: "Garcia Hernandez (2010)" })).toBeTruthy();
});

it("rien pendant que la réponse s'écrit, ni hors d'un chat", () => {
  render(<><Answer streaming text="Moreau (2019) dit" /><Answer thread={null} text="Moreau (2019) dit" /></>);
  flush();
  expect(send).not.toHaveBeenCalled();
});

it("un lien de l'agent montre la fiche de l'article", async () => {
  render(<Answer text="Voir [Knap et al. 1999](#atelier-zotero-passage?key=KNAP1999&page=4) ici." />);
  flush();
  expect(send).toHaveBeenCalledWith({ type: "zoteroCites", refs: ["KNAP1999"] });
  answer({ KNAP1999: KNAP });
  vi.useRealTimers();
  fireEvent.focus(screen.getByRole("link", { name: "Knap et al. 1999" }));
  const note = await screen.findByRole("tooltip");
  expect([...note.children].map((line) => line.textContent)).toEqual([
    "Narrowband to broadband albedo", "Knap, Brock, Oerlemans, Willis", "Int. J. Remote Sens. · 1999 · p. 4",
  ]);
});

it("hors connexion, la demande attend ; un ajout dans Zotero la refait", () => {
  send.mockReturnValue(false);
  render(<Answer text="Comme Fischer (2012)." />);
  flush();
  send.mockReset().mockReturnValue(true);
  act(() => resumeCitedArticles());
  flush();
  expect(send).toHaveBeenCalledTimes(1);
  answer({ "Fischer (2012)": null, "Comme Fischer (2012)": null });
  act(() => resumeCitedArticles());
  flush();
  expect(send).toHaveBeenCalledTimes(1);
  act(() => void relaySidecarMessage({ type: "zoteroChanged", revision: "r2" }));
  flush();
  expect(send).toHaveBeenCalledTimes(2);
  answer({ "Fischer (2012)": { ...KNAP, key: "FISCHER1" } });
  expect(screen.getByRole("link", { name: "Fischer (2012)" })).toBeTruthy();
});

it("une référence citée dans un passage ouvre son article, pas le passage", () => {
  const opened = vi.fn();
  window.addEventListener("chat-open-zotero-passage", opened);
  render(<PassageCard refData={{ kind: "zotero", key: "GREUELL4", pdfKey: "", pdfFile: "Greuell - 2004 - Conversions.pdf", page: 10, section: "", quote: "as in Knap et al. (1999)." }} />);
  answer({ "Knap et al. (1999)": KNAP });
  fireEvent.click(screen.getByRole("link", { name: "Knap et al. (1999)" }));
  window.removeEventListener("chat-open-zotero-passage", opened);
  expect(opened.mock.calls.map(([event]) => event.detail.key)).toEqual(["KNAP1999"]);
});

// Trace du contexte vivant sous la bulle user : « chapitre1.tex · lignes 23-25 ».
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, screen } from "@testing-library/react";
import { renderUi } from "../../test/render";
import { UserTurn } from "./turns";
import { setLanguage, t } from "../../lib/i18n";
import type { AgentEvent } from "../../lib/ws";

afterEach(cleanup);
beforeEach(() => setLanguage("fr"));

function renderTurn(event: Extract<AgentEvent, { kind: "user" }>, editingText: string | null = null) {
  return renderUi(<UserTurn event={event} index={0} timeFormat="24h" pinned={false}
    renderBubbleText={(value) => value} editingText={editingText} onEditingChange={vi.fn()}
    onEditSend={vi.fn()} restoresFiles={() => true} onRevert={vi.fn()} onTogglePin={vi.fn()} onOpenPaste={vi.fn()} />);
}

it("montre sous la bulle ce qui est parti avec le message", () => {
  renderTurn({ kind: "user", text: "Ce passage est-il cohérent ?", ts: 1,
    liveContext: { path: "/p/chapitre1.tex", name: "chapitre1.tex", lineFrom: 23, lineTo: 25, comments: 2 } });
  const trace = document.querySelector(".user-live-context")!;
  expect(trace).toHaveTextContent("chapitre1.tex · lignes 23-25");
  expect(trace.getAttribute("title")).toBe("/p/chapitre1.tex");
  expect(trace.getAttribute("aria-label")).toBe(t("live-context.trace", { name: "chapitre1.tex", where: "lignes 23-25" }));
  // Des mots seuls, comme les notes et les fichiers du message.
  expect(trace.querySelector("svg")).toBeNull();
  // la trace suit la bulle et précède l'heure
  const bubble = document.querySelector(".user-bubble-shell")!;
  expect(bubble.compareDocumentPosition(trace) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("page de PDF ; rien sans contexte ; rien pendant l'édition", () => {
  const { unmount } = renderTurn({ kind: "user", text: "q", liveContext: { path: "/a.pdf", name: "a.pdf", page: 7 } });
  expect(document.querySelector(".user-live-context")).toHaveTextContent("a.pdf · page 7");
  unmount();
  const plain = renderTurn({ kind: "user", text: "q" });
  expect(document.querySelector(".user-live-context")).toBeNull();
  plain.unmount();
  renderTurn({ kind: "user", text: "q", liveContext: { path: "/a.pdf", name: "a.pdf", page: 7 } }, "q");
  expect(document.querySelector(".user-live-context")).toBeNull();
});

it("« Proposer » de Word : citation sobre, ni ligne de fichier ni trace", async () => {
  setLanguage("fr");
  renderTurn({ kind: "user", text: "", ts: 1, label: "revCK.docx",
    files: [{ name: "revCK.docx", path: "/p/revCK.docx", kind: "file",
      reply: { author: "Christophe Kinnard", comment: "Pourquoi 0,6 et pas 0,5 ?", where: "¶ 17" } }],
    liveContext: { path: "/p/revCK.docx", name: "revCK.docx", paragraph: 17 } });
  const card = await screen.findByText("Pourquoi 0,6 et pas 0,5 ?");
  const reply = card.closest(".reply-card")!;
  expect(reply.querySelector(".reply-card-head")).toHaveTextContent("Réponse à Christophe · ¶ 17");
  expect(reply.getAttribute("title")).toBe("/p/revCK.docx");
  expect(document.querySelector(".margin-document")).toBeNull();
  expect(document.querySelector(".user-live-context")).toBeNull();
});

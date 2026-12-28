import { afterEach, expect, it } from "vitest";
import { syncTabEdges } from "./tabEdges";

afterEach(() => document.body.replaceChildren());

it("une barre inchangée pendant la frappe ne réécrit aucune bordure", () => {
  document.body.innerHTML = `
    <div data-chat-attached class="topbar">
      <div class="topbar-start"><div class="document-tab-shell" data-active="true"></div></div>
    </div>
    <main class="main-card"><div data-panel-id="chat"></div></main>`;
  const bar = document.querySelector<HTMLElement>(".topbar")!;
  const tab = bar.querySelector<HTMLElement>(".document-tab-shell")!;
  const panel = document.querySelector<HTMLElement>("[data-panel-id]")!;
  panel.getBoundingClientRect = () => new DOMRect(0, 0, 320, 480);
  syncTabEdges(bar);
  expect(document.querySelectorAll("[data-tab-edge]")).toHaveLength(2);
  expect(tab.hasAttribute("data-panel-edge")).toBe(true);
  const changes = new MutationObserver(() => {});
  changes.observe(document.body, {attributes: true, subtree: true});
  for (let n = 0; n < 30; n++) syncTabEdges(bar);
  expect(changes.takeRecords()).toHaveLength(0);
  changes.disconnect();
  tab.getBoundingClientRect = () => new DOMRect(14, 0, 60, 28);
  syncTabEdges(bar);
  expect(document.querySelectorAll("[data-tab-edge], [data-panel-edge]")).toHaveLength(0);
  tab.getBoundingClientRect = () => new DOMRect(0, 0, 60, 28);
  syncTabEdges(bar);
  syncTabEdges(null);
  expect(document.querySelectorAll("[data-tab-edge], [data-panel-edge]")).toHaveLength(0);
});

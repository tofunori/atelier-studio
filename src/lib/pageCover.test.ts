import { afterEach, describe, expect, it, vi } from "vitest";
import { PAGE_COVER_CHANGE, watchCover } from "./pageCover";

const place = (node: Element, left: number, top: number, width: number, height: number) => {
  node.getBoundingClientRect = () => new DOMRect(left, top, width, height);
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Un menu ouvert par Base UI : un portail dans <body>, le menu dedans. */
function openMenu(role: string, ...rect: [number, number, number, number]) {
  const portal = document.createElement("div");
  portal.setAttribute("data-base-ui-portal", "");
  const menu = document.createElement("div");
  menu.setAttribute("role", role);
  menu.setAttribute("data-open", "");
  place(menu, ...rect);
  portal.append(menu);
  document.body.append(portal);
  return { portal, menu };
}

function watchPage() {
  const page = document.createElement("div");
  place(page, 800, 88, 700, 800);
  document.body.append(page);
  const onChange = vi.fn();
  return { onChange, stop: watchCover(page, onChange) };
}

afterEach(() => { document.body.innerHTML = ""; });

describe("watchCover : ce qui s'ouvre au-dessus de la page native", () => {
  it("la page s'efface sous un menu et revient dès qu'il se ferme", async () => {
    const { onChange, stop } = watchPage();
    const { menu } = openMenu("menu", 1200, 40, 220, 400);
    await settle();
    expect(onChange.mock.calls).toEqual([[true]]);
    menu.removeAttribute("data-open");
    menu.setAttribute("data-closed", "");
    await settle();
    expect(onChange.mock.calls).toEqual([[true], [false]]);
    stop();
  });

  it("la visionneuse d'images, posée d'un bloc sur la fenêtre, compte aussi", async () => {
    const { onChange, stop } = watchPage();
    const viewer = document.createElement("div");
    viewer.setAttribute("role", "dialog");
    viewer.setAttribute("data-page-cover", "");
    place(viewer, 0, 0, 1512, 900);
    document.body.append(viewer);
    await settle();
    expect(onChange.mock.calls).toEqual([[true]]);
    viewer.remove();
    await settle();
    expect(onChange.mock.calls).toEqual([[true], [false]]);
    stop();
  });

  it("la colonne de gauche, déployée au survol, la recouvre quand elle l'atteint", () => {
    const { onChange, stop } = watchPage();
    const sheet = document.createElement("span");
    sheet.setAttribute("data-page-sheet", "");
    place(sheet, 0, 44, 256, 850);
    document.body.append(sheet);
    const announce = () => window.dispatchEvent(new Event(PAGE_COVER_CHANGE));
    announce();
    expect(onChange).not.toHaveBeenCalled();
    place(sheet, 0, 44, 820, 850);
    announce();
    sheet.remove();
    announce();
    expect(onChange.mock.calls).toEqual([[true], [false]]);
    stop();
  });

  it("un menu ouvert ailleurs, ou une infobulle, n'y change rien", async () => {
    const { onChange, stop } = watchPage();
    openMenu("menu", 20, 40, 220, 400);
    openMenu("tooltip", 1200, 100, 80, 24);
    await settle();
    expect(onChange).not.toHaveBeenCalled();
    stop();
  });

  it("suit un menu qui ne trouve sa place qu'après son montage", async () => {
    const { onChange, stop } = watchPage();
    const { portal, menu } = openMenu("dialog", 0, 0, 0, 0);
    await settle();
    expect(onChange).not.toHaveBeenCalled();
    place(menu, 900, 300, 320, 200);
    menu.setAttribute("style", "transform: translate(900px, 300px)");
    await settle();
    expect(onChange.mock.calls).toEqual([[true]]);
    portal.remove();
    await settle();
    expect(onChange.mock.calls).toEqual([[true], [false]]);
    stop();
  });

  it("n'écoute plus rien une fois arrêté", async () => {
    const { onChange, stop } = watchPage();
    stop();
    openMenu("menu", 1200, 40, 220, 400);
    await settle();
    expect(onChange).not.toHaveBeenCalled();
  });
});

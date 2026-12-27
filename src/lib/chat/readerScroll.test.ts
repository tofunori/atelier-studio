import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachReaderScroll, type ReaderScroll } from "./readerScroll";

// Les gestes entiers se rejouent dans un vrai navigateur
// (tests/visual/chat-defilement.spec.ts). Ici, les règles une à une, sur un fil
// dont on fixe la hauteur des rangées.
const VIEW = 400;
const IMAGE = 16;
let heights: number[];
let top: number;
let thread: HTMLElement;
/** Le bloc que la liste mesure, et le conteneur où se garde une place. */
let list: HTMLElement;
let content: HTMLElement;
let reader: ReaderScroll;
let following: boolean;
let away: boolean;
let resized: () => void;
let reduced: boolean;

const above = (row: number) => heights.slice(0, row).reduce((sum, height) => sum + height, 0);
const room = () => parseFloat(content.style.borderBottomWidth) || 0;
const end = () => Math.max(0, above(heights.length) + room() - VIEW);
const box = (y: number, height: number) => ({ top: y, bottom: y + height, left: 0, right: 600, height, width: 600 }) as DOMRect;
const images = (count: number) => vi.advanceTimersByTime(IMAGE * count);
const row = (index: number) => list.children[index].firstElementChild as HTMLElement;
const placeOf = (index: number) => above(index) - top;
/** Une rangée change de hauteur, comme la liste la remesure. */
const grow = (index: number, by: number) => {
  heights[index] += by;
  top = Math.min(top, end());
  resized();
};
const wheel = (deltaY: number, target: HTMLElement = thread) =>
  target.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }));
/** La personne fait défiler le fil à la molette, puis lâche. */
const scroll = (deltaY: number) => { wheel(deltaY); thread.scrollTop += deltaY; images(1); images(20); };

/** Un fil de rangées d'un paragraphe, ouvert depuis une seconde, à sa fin. */
function open(rows: number[], live = false) {
  heights = rows;
  thread = document.createElement("div");
  content = thread.appendChild(document.createElement("div"));
  content.className = "legend-list-content-container";
  list = content.appendChild(document.createElement("div"));
  Object.defineProperty(list, "offsetHeight", { configurable: true, get: () => Math.round(above(heights.length)) });
  for (const index of rows.keys()) {
    const container = list.appendChild(document.createElement("div"));
    const line = container.appendChild(document.createElement("div"));
    line.className = "timeline-virtual-row";
    const text = line.appendChild(document.createElement("p"));
    text.textContent = `Paragraphe ${index}.`;
    line.getBoundingClientRect = text.getBoundingClientRect = () => box(placeOf(index), heights[index]);
  }
  thread.getBoundingClientRect = () => box(0, VIEW);
  let told = false;
  Object.defineProperties(thread, {
    clientHeight: { get: () => VIEW },
    clientWidth: { get: () => 600 },
    scrollHeight: { get: () => Math.max(VIEW, above(heights.length) + room()) },
    // WebKit ne garde que la partie entière.
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        const next = Math.max(0, Math.min(end(), Math.trunc(value)));
        if (next === top) return;
        top = next;
        if (!told) requestAnimationFrame(() => { told = false; thread.dispatchEvent(new Event("scroll")); });
        told = true;
      },
    },
  });
  document.body.append(thread);
  reader = attachReaderScroll(thread, (nowFollowing, nowAway) => { following = nowFollowing; away = nowAway; });
  reader.setLive(live);
  images(70);
}

beforeEach(() => {
  vi.useFakeTimers();
  top = 0;
  following = true;
  away = false;
  reduced = false;
  vi.stubGlobal("matchMedia", () => ({ get matches() { return reduced; } }));
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resized = callback; }
    observe() {}
    disconnect() {}
  });
  document.elementFromPoint = (_x, y) => {
    const index = heights.findIndex((height, at) => y >= placeOf(at) && y < placeOf(at) + height);
    return index < 0 ? thread : row(index).firstElementChild;
  };
});
afterEach(() => {
  reader.stop();
  thread.remove();
  Reflect.deleteProperty(document, "elementFromPoint");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("la vue suit la fin", () => {
  it("à l'ouverture, elle y est d'un coup", () => {
    open([1000, 1000]);
    expect(top).toBe(1600);
  });

  it("pendant une réponse elle glisse, atteint la fin exacte, puis s'arrête", () => {
    open([1000, 1000], true);
    grow(1, 200);
    expect(top).toBe(1600);
    images(3);
    expect(top).toBeGreaterThan(1600);
    expect(top).toBeLessThan(1800);
    images(60);
    expect(top).toBe(1800);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("une ligne de texte monte en plusieurs pas sans traîner sur les derniers pixels", () => {
    open([1000, 1000], true);
    grow(1, 23);
    const steps: number[] = [];
    while (top < end() && steps.length < 20) {
      const before = top;
      images(1);
      steps.push(top - before);
    }
    expect(top).toBe(end());
    expect(steps.length).toBeLessThanOrEqual(9);
    expect(steps.every(step => step > 0 && step <= 6)).toBe(true);
    images(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("un mot ajouté à une bulle ne redemande pas la liste des rangées", async () => {
    open([1000, 1000], true);
    const scan = vi.spyOn(thread, "querySelectorAll");
    row(1).querySelector("p")!.append(" mot", document.createElement("span"));
    await Promise.resolve();
    expect(scan).not.toHaveBeenCalledWith(".timeline-virtual-row");
    list.appendChild(document.createElement("div"));
    await Promise.resolve();
    expect(scan).toHaveBeenCalledWith(".timeline-virtual-row");
  });

  it("au repos, ou sans animations, elle reste collée avant l'image suivante", () => {
    open([1000, 1000]);
    grow(1, 200);
    expect(top).toBe(1800);
    reduced = true;
    reader.setLive(true);
    grow(1, 200);
    expect(top).toBe(2000);
  });

  it("un tremblement du pavé tactile ne la détache pas", () => {
    open([1000, 1000], true);
    scroll(-3);
    images(60);
    expect(following).toBe(true);
    expect(top).toBe(1600);
  });

  it("une correction de la liste n'est pas un geste", () => {
    open([1000, 1000], true);
    reader.layout();
    thread.scrollTop -= 300;
    images(80);
    expect(following).toBe(true);
    expect(top).toBe(1600);
  });

  it.each([false, true])("date le mouvement à son émission quand la fin du tour bloque sa livraison (molette %s)", (manual) => {
    open([1000, 1000], true);
    if (manual) wheel(-28);
    const movement = new Event("scroll");
    Object.defineProperty(movement, "timeStamp", { value: performance.now() });
    // Le navigateur groupe le défilement et la correction de la liste.
    // Sur un cœur chargé, le message définitif est déjà en place quand
    // l'événement parvient au lecteur, 600 ms après son émission.
    images(16);
    reader.setLive(false);
    reader.layout();
    images(22);
    top -= 28;
    thread.dispatchEvent(movement);
    expect(following).toBe(!manual);
    images(60);
    reader.setHidden(true);
    grow(1, 260);
    reader.setHidden(false);
    images(60);
    expect(top).toBe(manual ? 1572 : end());
    expect(away).toBe(manual);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("respecte une remontée sans événement de molette après la stabilisation de la vue", () => {
    open([1000, 1000], true);
    const movement = new Event("scroll");
    Object.defineProperty(movement, "timeStamp", { value: performance.now() });
    top -= 120;
    thread.dispatchEvent(movement);
    images(30);
    expect([following, away, top]).toEqual([false, true, 1480]);
  });

  it.each([false, true])("garde une correction de hauteur transitoire distincte d'un geste (molette %s)", async (manual) => {
    open([1000, 1000], true);
    reader.setLive(false);
    reader.layout();
    images(34);
    if (manual) wheel(-28);
    // LegendList peut rétablir la même hauteur avant le passage du
    // MutationObserver. Le navigateur a déjà limité la position au bas
    // intermédiaire, et son événement scroll précède le ResizeObserver.
    list.style.height = "1972px";
    thread.scrollTop -= 28;
    list.style.height = "2000px";
    await Promise.resolve();
    images(60);
    expect(following).toBe(!manual);
    expect(top).toBe(manual ? 1572 : end());
  });
});

describe("la vue est à qui lit", () => {
  it.each([false, true])("le déplacement du même conteneur conserve les deux extrémités de la sélection (inverse %s)", async reverse => {
    open([1000, 300, 300], true);
    const holder = row(1).parentElement!;
    const start = row(1).firstChild!.firstChild!;
    const end = row(1).firstChild!.appendChild(document.createTextNode(" Neige fraîche"));
    const selection = document.getSelection()!;
    if (reverse) selection.setBaseAndExtent(end, 6, start, 4);
    else selection.setBaseAndExtent(start, 4, end, 6);
    document.dispatchEvent(new Event("selectionchange"));
    const before = selection.toString();
    expect(before).toContain("Neige");
    list.appendChild(holder);
    await Promise.resolve(); // MutationObserver, avant le prochain selectionchange
    expect(selection.toString()).toBe(before);
    expect(selection.anchorNode).toBe(reverse ? end : start);
    expect(selection.focusNode).toBe(reverse ? start : end);
    // Une désélection à la main au même instant reste définitive.
    selection.removeAllRanges();
    list.prepend(holder);
    await Promise.resolve();
    expect(selection.rangeCount).toBe(0);
  });

  it("une sélection n'est pas simulée sur une rangée réécrite ou définitivement démontée", async () => {
    open([1000, 300, 300], true);
    const holder = row(1).parentElement!;
    const text = row(1).firstChild!.firstChild as Text;
    const selection = document.getSelection()!;
    selection.setBaseAndExtent(text, 1, text, 6);
    document.dispatchEvent(new Event("selectionchange"));
    list.appendChild(holder);
    text.data = "Nouvelle phrase";
    await Promise.resolve();
    expect(selection.isCollapsed).toBe(true);
    selection.setBaseAndExtent(text, 1, text, 6);
    document.dispatchEvent(new Event("selectionchange"));
    holder.remove();
    await Promise.resolve();
    list.prepend(holder);
    await Promise.resolve();
    expect(selection.isCollapsed).toBe(true);
  });

  it("ignore les mesures et les gestes du panneau voisin quand le fil est masqué", () => {
    open([1000, 1000, 100], true);
    scroll(-200);
    const place = placeOf(1);
    reader.setHidden(true);
    expect(reader.onScreen()).toEqual([]);
    thread.dispatchEvent(new Event("scroll"));
    grow(0, 120);
    grow(2, 420);
    reader.layout();
    images(20);
    expect(top).toBe(1500);
    expect(vi.getTimerCount()).toBe(0);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown" }));
    reader.setHidden(false);
    images(20);
    expect(placeOf(1)).toBe(place);
    expect([following, away]).toEqual([false, true]);
  });

  it("revient directement au bas si la réponse s'est allongée derrière l'atelier", () => {
    open([1000, 1000], true);
    grow(1, 30);
    reader.setHidden(true);
    grow(1, 600);
    images(30);
    expect(top).toBe(1600);
    expect(vi.getTimerCount()).toBe(0);
    reader.setHidden(false);
    expect(top).toBe(end());
    // La vraie hauteur est souvent publiée après le premier rendu.
    grow(1, 120);
    expect(top).toBe(end());
    images(40);
    grow(1, 75);
    expect(top).toBeLessThan(end());
    images(60);
    expect(top).toBe(end());
    expect(following).toBe(true);
  });

  it("oublie une sélection effacée à couvert quand le lecteur revient à la fin", () => {
    open([1000, 1000], true);
    scroll(-200);
    const selection = document.getSelection()!;
    selection.selectAllChildren(row(1));
    document.dispatchEvent(new Event("selectionchange"));
    reader.setHidden(true);
    selection.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    images(30);
    reader.setHidden(false);
    expect(following).toBe(false);
    scroll(190);
    grow(1, 100);
    images(60);
    expect([following, top]).toEqual([true, end()]);
  });

  it("remonter l'arrête, et le texte lu ne bouge plus quoi qu'il arrive au-dessus ou en dessous", () => {
    open([1000, 1000, 100], true);
    scroll(-200);
    expect([following, away]).toEqual([false, true]);
    const place = placeOf(1);
    grow(2, 500);
    grow(0, 120);
    images(60);
    expect(placeOf(1)).toBe(place);
    grow(0, -300);
    expect(placeOf(1)).toBe(place);
  });

  it("ce qui bouge pendant qu'on fait défiler n'est jamais corrigé après coup", () => {
    open([1000, 1000, 100]);
    wheel(-200);
    thread.scrollTop -= 200;
    images(1);
    grow(0, 120);
    const place = placeOf(1);
    images(60);
    grow(2, 10);
    expect(placeOf(1)).toBe(place);
  });

  it("revenir à la fin reprend le suivi", () => {
    open([1000, 1000], true);
    scroll(-200);
    scroll(190);
    expect([following, away]).toEqual([true, false]);
    images(80);
    grow(1, 200);
    images(80);
    expect(top).toBe(1800);
  });

  it("revenir exactement à la position du dernier défilement automatique reprend le suivi", () => {
    open([1000, 1000], true);
    scroll(-200);
    scroll(200);
    expect([following, away]).toEqual([true, false]);
    grow(1, 100);
    images(80);
    expect(top).toBe(end());
  });

  it("revenir à la fin la reprend aussi quand un paragraphe y arrive au même instant", () => {
    open([1000, 1000], true);
    scroll(-200);
    grow(1, 100);
    images(60);
    // La molette s'arrête à la fin peinte ; le paragraphe est déjà dans la page.
    wheel(300);
    thread.scrollTop += 300;
    heights[1] += 41;
    images(1);
    expect([following, away]).toEqual([true, false]);
  });

  it("descendre jusqu'où la fin était il y a un moment n'est pas y revenir", () => {
    open([1000, 1000], true);
    scroll(-200);
    grow(1, 100);
    images(2);
    grow(1, 500);
    images(60);
    scroll(300);
    expect([following, away]).toEqual([false, true]);
  });

  it("retrouve la fin atteinte à la molette quand le rendu retarde son événement", () => {
    open([1000, 1000], true);
    scroll(-200);
    grow(1, 100);
    images(60);
    wheel(300);
    const movement = new Event("scroll");
    Object.defineProperty(movement, "timeStamp", { value: performance.now() });
    top += 300;
    expect(top).toBe(end());
    grow(1, 41);
    images(38);
    thread.dispatchEvent(movement);
    expect([following, away]).toEqual([true, false]);
    images(80);
    expect(top).toBe(end());
  });

  it("une réponse qui rétrécit jusqu'à la vue ne la reprend pas", () => {
    open([1000, 1000]);
    scroll(-200);
    images(60);
    grow(1, -300);
    images(60);
    expect(following).toBe(false);
  });

  it("faire défiler un bloc le garde en place, même arrivé à son bout", () => {
    open([1000, 1000, 100], true);
    const output = row(1).firstElementChild as HTMLElement;
    output.style.overflowY = "auto";
    Object.defineProperties(output, { scrollHeight: { get: () => 900 }, clientHeight: { get: () => 200 } });
    output.scrollTop = 690;
    const place = placeOf(1);
    wheel(20, output);
    output.scrollTop = 700;
    wheel(20, output);
    grow(2, 400);
    images(60);
    expect(following).toBe(false);
    expect(placeOf(1)).toBe(place);
  });

  it("un texte refait par React est reconnu, à sa place", () => {
    open([300, 300, 1000]);
    scroll(-900);
    const place = placeOf(1);
    const old = row(1).firstElementChild as HTMLElement;
    const fresh = old.cloneNode(true) as HTMLElement;
    fresh.getBoundingClientRect = old.getBoundingClientRect;
    old.replaceWith(fresh);
    grow(0, 80);
    expect(placeOf(1)).toBe(place);
  });

  it("ouvrir une ligne la garde sous les yeux et montre la suite sans la faire sortir", () => {
    open([1000, 380, 20]);
    const trigger = row(1).firstElementChild as HTMLElement;
    trigger.setAttribute("aria-expanded", "false");
    // React répond depuis la racine de la page, après le fil.
    document.addEventListener("click", () => {
      trigger.setAttribute("aria-expanded", "true");
      requestAnimationFrame(() => grow(1, 600));
    }, { once: true });
    trigger.click();
    images(60);
    expect(following).toBe(false);
    expect(placeOf(1)).toBeGreaterThanOrEqual(0);
    expect(placeOf(1)).toBeLessThanOrEqual(8);
  });

  it("dit quelles rangées sont sous ses yeux, et aucune tant que la vue suit la fin", () => {
    open([1000, 300, 300]);
    expect(reader.onScreen()).toEqual([]);
    scroll(-300);
    expect(reader.onScreen()).toEqual([row(0), row(1)]);
  });
});

describe("un autre mouvement tient la vue", () => {
  it.each(["pointerup", "pointercancel", "blur"])("une pression maintenue ne demande aucune image avant %s", (event) => {
    open([1000, 1000], true);
    thread.dispatchEvent(new Event("pointerdown"));
    grow(1, 36);
    images(125);
    expect(top).toBe(1600);
    expect(vi.getTimerCount()).toBe(0);
    const raf = vi.spyOn(window, "requestAnimationFrame");
    try {
      (event === "blur" ? window : document).dispatchEvent(new Event(event));
      images(10);
      expect(raf).not.toHaveBeenCalled();
      expect(top).toBe(1600);
      images(40);
      expect(top).toBe(end());
      expect(vi.getTimerCount()).toBe(0);
    } finally { raf.mockRestore(); }
  });

  it("ne scrute pas la fin du mouvement d'envoi quand elle sera annoncée", () => {
    open([1000, 1000], true);
    const finished = reader.takeOver(() => {});
    grow(1, 40);
    images(50);
    expect(vi.getTimerCount()).toBe(0);
    finished();
    images(40);
    expect(top).toBe(end());
    expect(vi.getTimerCount()).toBe(0);
  });

  it("une notification tardive après fermeture ne relance pas le fil", () => {
    open([1000, 1000], true);
    const finished = reader.takeOver(() => {});
    grow(1, 55);
    reader.stop();
    finished();
    expect(vi.getTimerCount()).toBe(0);
    images(50);
    expect(top).toBe(1600);
  });

  it("la fermeture annule aussi le réveil différé après le geste", () => {
    open([1000, 1000], true);
    thread.dispatchEvent(new Event("pointerdown"));
    grow(1, 55);
    images(3);
    document.dispatchEvent(new Event("pointerup"));
    expect(vi.getTimerCount()).toBe(1);
    reader.stop();
    expect(vi.getTimerCount()).toBe(0);
    images(40);
    expect(top).toBe(1600);
  });

  it("un événement de défilement au dernier pixel ne lance aucune image", () => {
    open([1000, 1000], true);
    thread.dispatchEvent(new Event("scroll"));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("un second appui suspend le réveil même si le texte continue de grandir", () => {
    open([1000, 1000], true);
    thread.dispatchEvent(new Event("pointerdown"));
    grow(1, 50);
    document.dispatchEvent(new Event("pointerup"));
    images(6);
    thread.dispatchEvent(new Event("pointerdown"));
    for (let i = 0; i < 80; i++) {
      grow(1, 2);
      reader.layout();
      images(1);
    }
    expect(vi.getTimerCount()).toBe(0);
    expect(top).toBe(1600);
    document.dispatchEvent(new Event("pointerup"));
    images(80);
    expect(top).toBe(end());
  });

  it("remonter pendant le délai annule le retour au bas de la réponse", () => {
    open([1000, 1000], true);
    thread.dispatchEvent(new Event("pointerdown"));
    grow(1, 60);
    document.dispatchEvent(new Event("pointerup"));
    images(2);
    scroll(-150);
    grow(1, 200);
    images(50);
    expect(following).toBe(false);
    expect(top).toBe(1450);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("le suivi attend qu'il ait fini", () => {
    open([1000, 1000], true);
    const giveBack = reader.takeOver(() => {});
    grow(1, 200);
    images(20);
    expect(top).toBe(1600);
    giveBack();
    images(80);
    expect(top).toBe(1800);
  });

  it("la personne qui remonte l'arrête, une seule fois", () => {
    open([1000, 1000], true);
    const cancel = vi.fn();
    const giveBack = reader.takeOver(cancel);
    scroll(-200);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(following).toBe(false);
    giveBack();
    reader.takeOver(() => {})();
    images(60);
    expect([top, following]).toEqual([1400, false]);
  });

  it("le bouton « Aller en bas » glisse jusqu'à la fin, même au repos", () => {
    open([1000, 1000]);
    scroll(-300);
    images(40);
    reader.follow(true);
    images(2);
    expect(top).toBeLessThan(1600);
    images(60);
    expect([top, following, away]).toEqual([1600, true, false]);
  });
});

describe("pendant une réponse, le fil ne rapetisse pas", () => {
  /** La liste écrit la hauteur du fil après avoir remesuré la rangée. */
  const measure = async (index: number, by: number) => {
    grow(index, by);
    list.style.height = `${above(heights.length)}px`;
    await Promise.resolve();
  };

  it("utilise les pixels écrits par la liste sans forcer son recalcul à chaque fragment", async () => {
    open([1000, 1000], true);
    const read = vi.spyOn(list, "offsetHeight", "get");
    for (let i = 0; i < 100; i++) await measure(1, 2);
    await measure(1, -44);
    expect(read).not.toHaveBeenCalled();
    expect(room()).toBe(44);
  });

  it("arrondit chaque mesure fractionnaire sans cumuler l'erreur des fragments", async () => {
    open([1000, 1000], true);
    const read = vi.spyOn(list, "offsetHeight", "get");
    for (let i = 0; i < 99; i++) await measure(1, -0.125);
    expect(room()).toBe(12);
    expect(read).not.toHaveBeenCalled();
  });

  it.each(["auto", "72%", "calc(100% - 12px)"])("consulte une fois la hauteur réelle pour %s", async (height) => {
    open([1000, 1000], true);
    const read = vi.spyOn(list, "offsetHeight", "get");
    grow(1, -70);
    list.style.height = height;
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(1);
    expect(room()).toBe(70);
  });

  it("une réflexion qui se replie laisse sa place, que la suite remplit", async () => {
    open([1000, 1000], true);
    await measure(1, -60);
    expect([room(), top]).toEqual([60, 1600]);
    await measure(1, 40);
    images(60);
    expect([room(), top]).toEqual([20, 1600]);
    await measure(1, 50);
    images(60);
    expect([room(), top]).toEqual([0, 1630]);
  });

  it("rejoint la fin quand la hauteur totale est corrigée après la dernière mesure de rangée", async () => {
    open([1000, 1000], true);
    grow(1, 23);
    images(50);
    expect(top).toBe(1623);
    // La liste rectifie son estimation sans redimensionner de rangée montée.
    heights[0] += 92;
    list.style.height = "2115px";
    await Promise.resolve();
    images(60);
    expect(top).toBe(end());
    expect(vi.getTimerCount()).toBe(0);
  });

  it("une correction de la liste seule respecte la ligne lue et un appui en cours", async () => {
    open([1000, 1000], true);
    thread.dispatchEvent(new Event("pointerdown"));
    heights[1] += 92;
    list.style.height = "2092px";
    await Promise.resolve();
    images(60);
    expect(vi.getTimerCount()).toBe(0);
    expect(top).toBe(1600);
    document.dispatchEvent(new Event("pointerup"));
    images(60);
    expect(top).toBe(end());
    scroll(-350);
    const placed = top;
    heights[1] += 92;
    list.style.height = "2184px";
    await Promise.resolve();
    images(60);
    expect(top).toBe(placed);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("deux replis de suite s'additionnent, jamais au-delà d'une fin d'étape", async () => {
    open([1000, 1000], true);
    await measure(1, -60);
    await measure(1, -80);
    expect(room()).toBe(140);
    await measure(1, -80);
    expect(room()).toBe(140);
  });

  it("au repos, ou quand la personne lit plus haut, rien n'est gardé", async () => {
    open([1000, 1000]);
    await measure(1, -60);
    expect([room(), top]).toEqual([0, 1540]);
    reader.stop();
    thread.remove();
    open([1000, 1000], true);
    scroll(-300);
    images(60);
    await measure(1, -60);
    expect(room()).toBe(0);
  });

  it("la réponse finie, la place est rendue en moins de 200 ms, sans à-coup", async () => {
    open([1000, 1000], true);
    await measure(1, -100);
    reader.setLive(false);
    const steps = Array.from({ length: 12 }, () => { const before = top; images(1); return before - top; });
    expect([room(), top]).toEqual([0, 1500]);
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...steps)).toBeLessThan(50);
  });

  it("« réduire les animations » : la place est rendue d'un coup", async () => {
    reduced = true;
    open([1000, 1000], true);
    await measure(1, -100);
    reader.setLive(false);
    images(1);
    expect([room(), top]).toEqual([0, 1500]);
  });

  it("le travail qui se replie à la fin emporte la place gardée : un seul mouvement", async () => {
    open([1000, 1000], true);
    await measure(1, -60);
    reader.setLive(false);
    await measure(0, -300);
    expect([room(), top]).toEqual([0, 1240]);
  });

  it("à qui lit plus haut, la place n'est rendue que sous la vue : rien ne bouge", async () => {
    open([1000, 1000], true);
    await measure(1, -100);
    scroll(-60);
    expect([room(), top]).toEqual([100, 1540]);
    reader.setLive(false);
    images(20);
    // 60 px étaient sous la vue ; les 40 autres se verraient partir
    expect([room(), top]).toEqual([40, 1540]);
    scroll(-60);
    expect([room(), top]).toEqual([0, 1480]);
  });

  it("la place rendue avec le fil : rien ne reste après son départ", async () => {
    open([1000, 1000], true);
    await measure(1, -60);
    reader.stop();
    expect(room()).toBe(0);
  });
});

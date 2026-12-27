// La marge annotée (design 2026-08-21) : une seule colonne à gauche du
// transcript porte les repères de prompt, les épingles et leur nom. Elle
// remplace le rail de pastilles (quatre formes + couleur libre), dont la
// variation n'encodait rien.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

import Chat from "../Chat";
import { defile, finDuFil, renderUi, resetTestState } from "../../test/render";
import { events, FIXED_TS } from "../../test/fixtures";

function chatProps(over: Partial<Parameters<typeof Chat>[0]> = {}): Parameters<typeof Chat>[0] {
  return {
    events: [],
    workingSince: null,
    commands: [],
    files: [],
    recentFiles: [],
    zoteroItems: [],
    injectText: null,
    onInjected: vi.fn(),
    attachments: [],
    onRemoveAttachment: vi.fn(),
    onQuote: vi.fn(),
    threadId: "thread-A",
    onPasteImage: vi.fn(),
    onPasteText: vi.fn(),
    onStop: vi.fn(),
    layout: "chat",
    onToggleExpand: vi.fn(),
    usage: null,
    onRevert: vi.fn(),
    onFork: vi.fn(),
    onEditSend: vi.fn(),
    onNewChat: vi.fn(),
    onOpenProject: vi.fn(),
    highlights: [],
    defaults: {
      defaultProvider: "claude",
      defaultModel: {},
      defaultEffort: {},
      defaultPermissionMode: "bypassPermissions",
    },
    pins: [],
    onStylePin: vi.fn(),
    onTogglePin: vi.fn(),
    disabled: false,
    onSubmit: vi.fn(),
    ...over,
  } as Parameters<typeof Chat>[0];
}

const TOUR = [
  events.user("Vérifie d'où vient le −0,00975", FIXED_TS),
  events.text("La découverte : le −0,00975 vient de l'ancien run.", FIXED_TS + 500),
];

beforeEach(() => resetTestState());
afterEach(() => cleanup());

describe("la marge annotée", () => {
  it("dépose un repère pour chaque prompt, sans que rien ne soit demandé", () => {
    renderUi(<Chat {...chatProps({ events: TOUR })} />);
    const reperes = document.querySelectorAll('.tl-mark[data-mark="prompt"]');
    expect(reperes).toHaveLength(1);
  });

  it("évite de mesurer les repères en suivi automatique puis repère la ligne lue à la molette", () => {
    vi.useFakeTimers();
    try {
      renderUi(<Chat {...chatProps({ events: [...TOUR, events.user("Encore", FIXED_TS + 800)] })} />);
      const host = finDuFil();
      const marks = document.querySelectorAll<HTMLElement>(".tl-mark");
      expect(marks).toHaveLength(2);
      act(() => vi.advanceTimersByTime(250));
      const first = document.getElementById("message-0")!;
      const last = document.getElementById("message-2")!;
      vi.spyOn(first, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 50));
      vi.spyOn(last, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 500, 400, 50));
      // La réponse vient de grandir. Pendant deux images, le défilement
      // automatique n'a pas encore terminé son mouvement.
      const search = vi.spyOn(document, "getElementById");
      Object.defineProperty(host, "scrollTop", { get: () => 1600, set: () => {}, configurable: true });
      Object.defineProperty(host, "scrollHeight", { value: 2200, configurable: true });
      fireEvent.scroll(host);
      act(() => vi.advanceTimersByTime(35));
      expect(search).not.toHaveBeenCalledWith("message-0");
      expect(marks[1].dataset.here).toBe("true");
      Object.defineProperty(host, "scrollTop", { value: 1600, writable: true, configurable: true });
      defile(host, 600);
      act(() => vi.advanceTimersByTime(35));
      expect(search).toHaveBeenCalledWith("message-0");
      expect(marks[0].dataset.here).toBe("true");
      fireEvent.click(document.querySelector(".ui-scroll-to-bottom")!);
      expect(marks[1].dataset.here).toBe("true");
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  // Décision 2026-08-21 (Thierry) : l'accent ne double plus tout le côté du
  // message — sur un long message le filet devenait une barre d'un écran de
  // haut. La marge seule porte l'épingle.
  it("marque l'épingle dans la marge, et ne peint rien le long du message", () => {
    renderUi(<Chat {...chatProps({
      events: TOUR,
      pins: [{ index: 1, label: "La découverte", anchor: "La découverte" }],
    })} />);
    expect(document.querySelectorAll('.tl-mark[data-mark="pin"]')).toHaveLength(1);
    expect(document.querySelector(".timeline-virtual-row.is-pinned")).toBeNull();
  });

  it("nomme l'épingle en toutes lettres — le nom n'attend plus le survol", () => {
    renderUi(<Chat {...chatProps({
      events: TOUR,
      pins: [{ index: 1, label: "La découverte", anchor: "La découverte" }],
    })} />);
    expect(screen.getByRole("button", { name: /La découverte/ })).toBeTruthy();
  });

  // Bug mesuré 2026-08-23 : cliquer un repère laissait autoFollow engagé — le
  // filet du suivi re-visait le bas du fil ~300 ms après le saut, et le lecteur
  // n'atterrissait jamais sur le message visé. Le clic doit désengager le
  // suivi ; le bouton « revenir en bas » devient alors le chemin du retour.
  it("désengage le suivi automatique au clic sur un repère", () => {
    renderUi(<Chat {...chatProps({ events: TOUR })} />);
    finDuFil().scrollTop = 1000; // le saut vers le message, que jsdom ne fait pas
    const bottomBtn = document.querySelector(".ui-scroll-to-bottom")!;
    expect(bottomBtn.getAttribute("data-active")).toBe("false");
    fireEvent.click(document.querySelector('.tl-mark[data-mark="prompt"]')!);
    expect(bottomBtn.getAttribute("data-active")).toBe("true");
  });

  it("n'offre plus de forme d'épingle à choisir dans le menu de l'entrée", () => {
    renderUi(<Chat {...chatProps({
      events: TOUR,
      pins: [{ index: 1, label: "La découverte", anchor: "La découverte" }],
    })} />);
    fireEvent.contextMenu(document.querySelector('.tl-mark[data-mark="pin"]')!);
    expect(document.querySelector(".pin-menu")).toBeTruthy();
    expect(document.querySelector(".pin-style-btn")).toBeNull();
  });
  // Variante B (Thierry 2026-11-09) : la marge se tait pendant la lecture et
  // ne s'éveille que quand on fait défiler soi-même — pas au défilement
  // automatique d'un tour en cours.
  it("s'éveille à la molette puis se rendort", () => {
    vi.useFakeTimers();
    try {
      renderUi(<Chat {...chatProps({ events: TOUR })} />);
      const marge = document.querySelector<HTMLElement>(".tl-marge")!;
      const host = document.querySelector<HTMLElement>(".messages")!;
      expect(marge.dataset.awake).toBeUndefined();
      fireEvent.scroll(host);
      expect(marge.dataset.awake).toBeUndefined();
      fireEvent.wheel(host, { deltaY: 40 });
      expect(marge.dataset.awake).toBe("true");
      vi.advanceTimersByTime(1300);
      expect(marge.dataset.awake).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

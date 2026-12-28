import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";

const { wsSendMock } = vi.hoisted(() => ({ wsSendMock: vi.fn((_msg: Record<string, unknown>) => true) }));
vi.mock("../lib/wsBus", () => ({ wsSend: wsSendMock }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => undefined) }));

import { openUrl } from "@tauri-apps/plugin-opener";
import QuickAsk from "./QuickAsk";
import { renderUi, resetTestState } from "../test/render";
import { makeProviderInfo } from "../test/fixtures";
import type { QaContext } from "../lib/quickAskContext";
import { parseAnnotationBlock } from "../lib/annotations";
import { agoText } from "../lib/dateText";
import { t } from "../lib/i18n";

const providers = [
  makeProviderInfo({ id: "claude", label: "Claude", models: ["claude-fable-5", "claude-sonnet-5"], defaultModel: "claude-fable-5" }),
  makeProviderInfo({ id: "codex", label: "Codex", models: ["gpt-5.6-luna", "gpt-5.5"], defaultModel: "gpt-5.5", efforts: ["low", "medium", "high", "xhigh", "max"] }),
  // Catalogue vivant tel que la CLI l'annonce : le libellé vient de `modelLabels`.
  makeProviderInfo({ id: "opencode", label: "OpenCode", models: ["glm-5.3", "glm-5.3-flash"], defaultModel: "glm-5.3", modelLabels: { "glm-5.3": "GLM 5.3", "glm-5.3-flash": "GLM 5.3 Flash" }, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"] }),
];

type Props = Partial<React.ComponentProps<typeof QuickAsk>>;
function quickAsk(props: Props = {}) {
  return (
    <QuickAsk
      minimized={false}
      draft=""
      providers={providers}
      defaultProvider="opencode"
      defaultModels={{ opencode: "glm-5.3" }}
      defaultEfforts={{ opencode: "high" }}
      onMinimize={vi.fn()}
      onClose={vi.fn()}
      onInject={vi.fn()}
      onPromote={vi.fn(() => true)}
      onPromoted={vi.fn()}
      saveImage={vi.fn(async () => ({ path: "/tmp/pasted/shot.png", name: "shot.png" }))}
      {...props}
    />
  );
}

/** Rend la fenêtre ; elle vit dans un portail, `container` est donc la page. */
function renderQuickAsk(activeThreadId?: string, context?: QaContext, props: Props = {}) {
  const view = renderUi(quickAsk({ activeThreadId, context, ...props }));
  return { ...view, container: document.body, rerender: (next: Props) => view.rerender(quickAsk({ activeThreadId, context, ...props, ...next })) };
}

const field = () => document.querySelector(".qa-input") as HTMLTextAreaElement;
const button = (name: string) => screen.getByRole("button", { name });
const lastSent = () => wsSendMock.mock.calls[wsSendMock.mock.calls.length - 1]?.[0] as Record<string, unknown>;

/** Pose une question et rend l'identifiant de la conversation. */
function ask(question: string) {
  fireEvent.change(field(), { target: { value: question } });
  fireEvent.keyDown(field(), { key: "Enter" });
  return lastSent()?.qaId as string;
}
function receive(qaId: string, ...events: Record<string, unknown>[]) {
  act(() => {
    for (const event of events) window.dispatchEvent(new CustomEvent("qa-event", { detail: { qaId, event } }));
  });
}
/** Une question et sa réponse, tour fini. */
function exchange(question = "pourquoi ?", answer = "parce que.") {
  const qaId = ask(question);
  receive(qaId, { kind: "text", text: answer }, { kind: "done", ok: true });
  return qaId;
}

beforeEach(() => {
  resetTestState();
  localStorage.removeItem("atelier-studio.qaBox");
  wsSendMock.mockReset().mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("question rapide", () => {
  it("part avec l'agent par défaut, son modèle et son effort", async () => {
    renderQuickAsk();
    expect(screen.getByText("GLM 5.3")).toBeTruthy();
    expect(screen.getByText("High")).toBeTruthy();

    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "Question rapide" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(wsSendMock).toHaveBeenCalledWith(expect.objectContaining({
      type: "quickAsk",
      prompt: "Question rapide",
      provider: "opencode",
      model: "glm-5.3",
      effort: "high",
    })));
  });

  it("nomme l'agent tant que ses modèles ne sont pas connus", () => {
    renderQuickAsk(undefined, undefined, { providers: [] });
    expect(button("Quick question model · OpenCode")).toBeTruthy();
    ask("déjà là ?");
    expect(lastSent()).toMatchObject({ provider: "opencode", model: "", effort: "" });
  });

  // Le Quick Ask lançait son CLI dans $HOME : ni CLAUDE.md, ni git, ni les
  // fichiers dont la conversation parlait. Il suit le projet ouvert.
  it("reste SCELLÉ par défaut : aucun projectRoot, donc rien à fouiller", async () => {
    // Régression 2026-09-02 : le Quick Ask avait reçu l'accès au projet pour
    // tout le monde le 2026-08-31. Sans projectRoot, le CLI n'a pas de
    // dossier où chercher — la porte est fermée pour de vrai, pas seulement
    // demandée poliment dans la consigne.
    renderQuickAsk(undefined, undefined, { activeProject: "/Users/x/Documents/atelier-studio" });
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "où est le coefficient ?" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(wsSendMock).toHaveBeenCalledWith(expect.objectContaining({
      type: "quickAsk",
      projectRoot: "",
    })));
    const envoi = wsSendMock.mock.calls[wsSendMock.mock.calls.length - 1]?.[0] as unknown as { prompt: string };
    expect(envoi.prompt).not.toMatch(/ouvrir les fichiers du projet/i);
  });

  it("lance le CLI dans le projet ouvert quand le bouton de fouille est allumé", async () => {
    renderQuickAsk(undefined, undefined, { activeProject: "/Users/x/Documents/atelier-studio" });
    fireEvent.click(screen.getByRole("button", { name: t("qa.search-off") }));
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "où est le coefficient ?" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(wsSendMock).toHaveBeenCalledWith(expect.objectContaining({
      type: "quickAsk",
      projectRoot: "/Users/x/Documents/atelier-studio",
    })));
    const envoi = wsSendMock.mock.calls[wsSendMock.mock.calls.length - 1]?.[0] as unknown as { prompt: string };
    expect(envoi.prompt).toMatch(/ouvrir les fichiers du projet/i);
  });

  it("ouvre un sélecteur complet provider, modèle et effort", async () => {
    renderQuickAsk();
    fireEvent.click(screen.getByRole("button", { name: "Quick question model · GLM 5.3 · High" }));

    expect(await screen.findByRole("combobox", { name: "Provider" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: /^(Modèle|Model)$/ })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Effort" })).toBeTruthy();

    fireEvent.click(screen.getByRole("combobox", { name: "Provider" }));
    expect(await screen.findByRole("option", { name: "Claude" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Codex" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "OpenCode" })).toBeTruthy();
  });

  it("laisse la place à l'agent par défaut quand le sien n'est plus là, sinon au premier qui répond", () => {
    localStorage.setItem("atelier-studio.qaSelection", JSON.stringify({ provider: "grok", model: "grok-4.6", effort: "high" }));
    renderQuickAsk();
    ask("encore là ?");
    expect(lastSent()).toMatchObject({ provider: "opencode", model: "glm-5.3", effort: "high" });
    cleanup();
    renderQuickAsk(undefined, undefined, { providers: providers.filter((info) => info.id !== "opencode") });
    ask("et maintenant ?");
    expect(lastSent()).toMatchObject({ provider: "claude", model: "claude-fable-5" });
  });

  it("garde le texte et le dit quand Atelier est hors ligne", () => {
    wsSendMock.mockReturnValue(false);
    renderQuickAsk();
    ask("pourquoi ?");
    expect(field().value).toBe("pourquoi ?");
    expect(screen.getByRole("alert").textContent).toBe(t("common.offline"));
    expect(document.querySelector("[data-qa-msg]")).toBeNull();
  });

  it("remet à l'agent l'échange qu'il n'a pas vécu, sans les erreurs", () => {
    renderQuickAsk();
    exchange("quand commence la fonte ?", "en mai");
    receive(ask("et la fin ?"), { kind: "error", message: "limite atteinte" });
    ask("et la fin ?");
    expect(lastSent().history).toEqual([
      { role: "user", text: "quand commence la fonte ?" },
      { role: "assistant", text: "en mai" },
      { role: "user", text: "et la fin ?" },
    ]);
  });
});

describe("arrêt", () => {
  it("arrête le tour et dit que la réponse est coupée", () => {
    renderQuickAsk();
    const qaId = ask("explique");
    receive(qaId, { kind: "delta", text: "Le début de" });
    fireEvent.click(button(t("action.interrupt")));
    expect(lastSent()).toEqual({ type: "quickAskStop", qaId });
    receive(qaId, { kind: "done", ok: true, stopped: true });
    expect(document.querySelector('[data-qa-msg="1"]')?.textContent).toContain("Le début de");
    expect(document.querySelector(".qa-msg-stopped")?.textContent).toBe(t("chat.turn-interrupted"));
    expect(button(t("action.send"))).toBeTruthy();
  });

  it("ne laisse plus rien entrer après la fin", () => {
    renderQuickAsk();
    const qaId = exchange("explique", "La réponse.");
    receive(qaId, { kind: "done", ok: true, stopped: true }, { kind: "delta", text: "un reste" });
    expect(document.querySelectorAll("[data-qa-msg]")).toHaveLength(2);
    expect(document.querySelector(".qa-msg-stopped")).toBeNull();
  });

  it("s'arrête quand même si le serveur est injoignable", () => {
    renderQuickAsk();
    ask("explique");
    wsSendMock.mockReturnValue(false);
    fireEvent.click(button(t("action.interrupt")));
    expect(document.querySelector(".qa-msg-stopped")).not.toBeNull();
  });
});

describe("quitter la fenêtre", () => {
  const escape = () => fireEvent.keyDown(field(), { key: "Escape" });

  it("se ferme par sa croix, et par Échap quand rien ne se perdrait", async () => {
    const onClose = vi.fn();
    const onMinimize = vi.fn();
    renderQuickAsk(undefined, undefined, { onClose, onMinimize });
    fireEvent.click(button(t("action.close")));
    expect(onClose).toHaveBeenCalledTimes(1);
    exchange();
    escape();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
    expect(onMinimize).not.toHaveBeenCalled();
  });

  it("se replie par Échap tant qu'un brouillon ou une réponse est en cours", async () => {
    const onClose = vi.fn();
    const onMinimize = vi.fn();
    renderQuickAsk(undefined, undefined, { onClose, onMinimize });
    fireEvent.change(field(), { target: { value: "un brouillon" } });
    escape();
    await waitFor(() => expect(onMinimize).toHaveBeenCalledTimes(1));
    ask("pourquoi ?");
    escape();
    await waitFor(() => expect(onMinimize).toHaveBeenCalledTimes(2));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("arrête l'agent quand on la ferme pendant qu'il répond", () => {
    renderQuickAsk();
    const qaId = ask("pourquoi ?");
    fireEvent.click(button(t("action.close")));
    expect(lastSent()).toEqual({ type: "quickAskStop", qaId });
  });

  it("déplacée, laisse passer l'Échap tapé ailleurs dans l'app", async () => {
    localStorage.setItem("atelier-studio.qaBox", JSON.stringify({ x: 40, y: 40, w: 500, v: 2 }));
    const onClose = vi.fn();
    const elsewhere = document.body.appendChild(document.createElement("input"));
    renderQuickAsk(undefined, undefined, { onClose });
    await waitFor(() => expect(document.activeElement).toBe(field()));
    act(() => elsewhere.focus());
    fireEvent.keyDown(elsewhere, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    act(() => field().focus());
    escape();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    elsewhere.remove();
  });
});

describe("repliée", () => {
  it("dit qu'elle travaille, puis qu'une réponse attend, et rien une fois rouverte", () => {
    const onSign = vi.fn();
    const { rerender } = renderQuickAsk(undefined, undefined, { onSign });
    const qaId = ask("pourquoi ?");
    expect(onSign).toHaveBeenLastCalledWith("busy");
    rerender({ minimized: true });
    expect(field()).toBeNull();
    receive(qaId, { kind: "text", text: "parce que." }, { kind: "done", ok: true });
    expect(onSign).toHaveBeenLastCalledWith("answered");
    rerender({ minimized: false });
    expect(onSign).toHaveBeenLastCalledWith("idle");
    expect(document.querySelector(".qa-body")?.textContent).toContain("parce que.");
  });

  it("reçoit ce qu'on lui envoie du chat sans perdre le brouillon", () => {
    renderQuickAsk();
    fireEvent.change(field(), { target: { value: "D'abord ceci." } });
    act(() => {
      window.dispatchEvent(new CustomEvent("qa-add-context", {
        detail: { context: { selection: "partial pooling" }, draft: "Puis cela ?" },
      }));
    });
    expect(field().value).toBe("D'abord ceci.\nPuis cela ?");
    expect(document.querySelector(".qa-ctx")?.textContent).toContain("partial pooling");
  });
});

describe("ouvrir en chat", () => {
  const relay = (type: string, detail: object) => act(() => { window.dispatchEvent(new CustomEvent(type, { detail })); });

  it("attend que le chat existe avant de l'ouvrir", () => {
    const onPromote = vi.fn(() => true);
    const onPromoted = vi.fn();
    renderQuickAsk(undefined, undefined, { onPromote, onPromoted });
    const qaId = exchange("Pourquoi la tendance change-t-elle de signe après 2015 ?");
    fireEvent.click(button(t("qa.promote")));
    expect(onPromote).toHaveBeenCalledWith(qaId, "Pourquoi la tendance change-t-elle de si");
    expect(onPromoted).not.toHaveBeenCalled();
    relay("qa-promoted", { qaId: "une autre", threadId: "t-0" });
    expect(onPromoted).not.toHaveBeenCalled();
    relay("qa-promoted", { qaId, threadId: "t-1" });
    expect(onPromoted).toHaveBeenCalledWith("t-1");
  });

  it("garde la fenêtre et dit pourquoi quand le chat ne peut pas s'ouvrir", () => {
    const onPromoted = vi.fn();
    renderQuickAsk(undefined, undefined, { onPromoted });
    const qaId = exchange();
    fireEvent.click(button(t("qa.promote")));
    relay("qa-promote-error", { qaId, code: "expired", message: "message du serveur" });
    expect(screen.getByRole("alert").textContent).toBe(t("qa.promote-expired"));
    fireEvent.click(button(t("qa.promote")));
    relay("qa-promote-error", { qaId, code: "store", message: "disque plein" });
    expect(screen.getByRole("alert").textContent).toBe("disque plein");
    expect(onPromoted).not.toHaveBeenCalled();
  });

  it("n'attend pas sans fin un serveur muet", () => {
    vi.useFakeTimers();
    try {
      renderQuickAsk();
      exchange();
      fireEvent.click(button(t("qa.promote")));
      act(() => { vi.advanceTimersByTime(10_000); });
      expect(screen.getByRole("alert").textContent).toBe(t("projects.create-timeout"));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("rendu des réponses", () => {
  // Un turn codex qui échoue en amont (effort refusé par le provider, clé
  // invalide…) ne produit AUCUN événement `error` : seulement `done` avec
  // ok:false et le détail dans `result`. Le réducteur l'ignorait et la
  // fenêtre restait muette (capture Thierry 2026-08-29 : ollama-cloud +
  // xhigh → 400 silencieux).
  it("affiche l'échec quand le turn se termine par done ok:false", () => {
    const { container } = renderQuickAsk();
    receive(ask("pourquoi"), {
      kind: "done", ok: false,
      result: JSON.stringify({ error: { message: "Provider error 400: invalid reasoning value: 'xhigh'" } }),
    });
    expect(container.querySelector(".qa-msg-error")?.textContent).toContain("Provider error 400: invalid reasoning value: 'xhigh'");
    // et la fenêtre est prête pour une nouvelle question
    ask("encore");
    expect(wsSendMock.mock.calls.length).toBe(2);
  });

  it("affiche un échec générique quand done ok:false n'a pas de détail", () => {
    const { container } = renderQuickAsk();
    receive(ask("pourquoi"), { kind: "done", ok: false, result: "" });
    expect(container.querySelector(".qa-msg.assistant .qa-msg-error")?.textContent).toContain(t("qa.turn-failed"));
  });

  it("rend un tableau et un lien comme dans le chat", () => {
    const { container } = renderQuickAsk();
    const input = container.querySelector(".qa-input") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "compare" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const qaId = wsSendMock.mock.calls[wsSendMock.mock.calls.length - 1]?.[0]?.qaId as string;
    const text = "| Méthode | Source |\n| --- | --- |\n| Dilution | [Khan](https://example.org/khan) |";
    act(() => {
      window.dispatchEvent(new CustomEvent("qa-event", { detail: { qaId, event: { kind: "text", text } } }));
    });
    expect(screen.getByRole("table").closest(".md-table")).toBeInTheDocument();
    // un <a> nu remplaçait toute l'app par la page du lien
    expect(fireEvent.click(screen.getByRole("link", { name: "Khan" }))).toBe(false);
    expect(openUrl).toHaveBeenCalledWith("https://example.org/khan");
  });

  it("rend les maths que le modèle écrit en \\[...\\], comme le chat", async () => {
    const { container } = renderQuickAsk();
    exchange("et la formule ?", "Le modèle :\n\n\\[ \\beta_{\\text{feu}} \\times x_{\\text{feu}} \\]");
    // la formule est composée — plus aucun délimiteur brut à l'écran
    await waitFor(() => expect(container.querySelector(".katex")).not.toBeNull(), { timeout: 4000 });
    expect(container.textContent).not.toContain("\\[");
  });
});

describe("modèle suivi", () => {
  it("part avec le modèle du fil actif, pas avec son propre défaut", () => {
    localStorage.setItem("atelier-studio.modelSel.thread:fil-1", JSON.stringify({
      activeProvider: "codex",
      byProvider: { codex: { model: "gpt-5.5", effort: "xhigh", permissionMode: "ask", fastMode: false } },
    }));
    renderQuickAsk("fil-1");
    ask("et ça ?");
    expect(lastSent()).toMatchObject({
      provider: "codex", model: "gpt-5.5", effort: "xhigh",
    });
  });

  it("garde son propre choix quand aucun fil n'est actif", () => {
    renderQuickAsk();
    ask("et ça ?");
    expect(lastSent()).toMatchObject({ provider: "opencode", model: "glm-5.3" });
  });
});

describe("fenêtre redimensionnable", () => {
  it("déplacée, suit encore la hauteur de son contenu", () => {
    const { container } = renderQuickAsk();
    const pop = container.querySelector(".qa-pop") as HTMLElement;
    fireEvent.mouseDown(container.querySelector(".qa-head") as HTMLElement, { clientX: 10, clientY: 10 });
    fireEvent.mouseMove(window, { clientX: 60, clientY: 40 });
    fireEvent.mouseUp(window);
    expect(pop.style.left).not.toBe("");
    expect(pop.style.height).toBe("");
  });

  it("offre les huit prises d'une fenêtre — quatre bords, quatre coins", () => {
    const { container } = renderQuickAsk();
    for (const edge of ["n", "s", "e", "w", "ne", "nw", "se", "sw"]) {
      expect(container.querySelector(`.qa-resize-${edge}`)).not.toBeNull();
    }
  });

  // Au-dessus de la galerie (une iframe), le pointeur quitte le document
  // parent dès qu'il la survole et le glissement se fige. La convention du
  // repo — body.dragging → iframe { pointer-events: none } — neutralise les
  // iframes le temps du geste. Le splitter et la biblio la posent déjà.
  it("neutralise les iframes pendant le geste, puis les rend", () => {
    const { container } = renderQuickAsk();
    fireEvent.mouseDown(container.querySelector(".qa-resize-se") as HTMLElement);
    expect(document.body.classList.contains("dragging")).toBe(true);
    fireEvent.mouseUp(window);
    expect(document.body.classList.contains("dragging")).toBe(false);
  });

  it("neutralise aussi les iframes pendant le déplacement de la fenêtre", () => {
    const { container } = renderQuickAsk();
    fireEvent.mouseDown(container.querySelector(".qa-head") as HTMLElement);
    expect(document.body.classList.contains("dragging")).toBe(true);
    fireEvent.mouseUp(window);
    expect(document.body.classList.contains("dragging")).toBe(false);
  });

  it("tirer le bord gauche recule l'origine et élargit", () => {
    const { container } = renderQuickAsk();
    const pop = container.querySelector(".qa-pop") as HTMLElement;
    pop.getBoundingClientRect = () => ({
      left: 100, top: 50, width: 640, height: 400, right: 740, bottom: 450, x: 100, y: 50,
      toJSON: () => ({}),
    }) as DOMRect;
    fireEvent.mouseDown(container.querySelector(".qa-resize-w") as HTMLElement);
    fireEvent.mouseMove(window, { clientX: 40, clientY: 300 });
    fireEvent.mouseUp(window);
    const style = pop.getAttribute("style") ?? "";
    expect(style).toContain("left: 40px");
    expect(style).toContain("width: 700px");
  });
});

describe("contexte visible", () => {
  const ctx: QaContext = {
    selection: "partial pooling",
    message: "C'est ça le partial pooling : chaque zone emprunte à la moyenne.",
    role: "assistant",
    threadTitle: "Modèle hiérarchique",
  };

  // La puce était un bloc frère du champ : deux bordures, deux marges, elle se
  // lisait comme un objet posé par-dessus la boîte (capture Thierry
  // 2026-08-31). Elle vit maintenant DANS le cadre du composeur.
  it("pose la citation dans le cadre du composeur, pas au-dessus", () => {
    const { container } = renderQuickAsk(undefined, ctx);
    expect(container.querySelector(".qa-composer .qa-ctx")).toBeTruthy();
    expect(container.querySelector(".qa-composer .qa-input")).toBeTruthy();
  });

  // Le CSS coupe à deux lignes (line-clamp) : couper AUSSI à 90 caractères
  // dans le code rendait la deuxième ligne inutile.
  it("laisse la citation entière au CSS plutôt que de la tronquer à 90 caractères", () => {
    const longue = "a".repeat(140);
    const { container } = renderQuickAsk(undefined, { ...ctx, selection: longue });
    expect(container.querySelector(".qa-ctx-quote")?.textContent).toBe(longue);
  });

  it("nomme d'où vient le passage cité", () => {
    const { container } = renderQuickAsk(undefined, ctx);
    expect(container.querySelector(".qa-ctx-source")?.textContent).toBe("Modèle hiérarchique");
  });

  it("garde la sélection sous les yeux une fois la question envoyée", () => {
    const { container } = renderQuickAsk(undefined, ctx);
    ask("explique");
    // le passage a quitté le champ : il est parti avec la question…
    expect(container.querySelector(".qa-ctx")).toBeNull();
    // …dans la même bulle que celle du chat, que le chat promu saura relire
    expect(container.querySelector(".anno-said-quote")?.textContent).toBe("partial pooling");
    expect(container.querySelector(".anno-said-note")?.textContent).toBe("explique");
    expect(parseAnnotationBlock(lastSent().question as string)?.items).toMatchObject([
      { text: "partial pooling", note: "explique" },
    ]);
  });
});

describe("sélection dans la réponse", () => {
  // La capsule existait seulement dans le chat principal : surligner un
  // passage de la réponse du Quick Ask n'offrait rien (capture Thierry
  // 2026-08-31). Ici « Ajouter au chat » vise le Quick Ask lui-même.
  function selectionner(node: Node, text: string) {
    vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => text,
      rangeCount: 1,
      getRangeAt: () => ({
        startContainer: node,
        getBoundingClientRect: () => ({ left: 100, width: 40, top: 200 }),
      }),
      removeAllRanges: () => {},
    } as unknown as Selection);
  }

  it("pose le passage surligné en contexte de la question suivante", async () => {
    const { container } = renderQuickAsk();
    exchange("explique", "Le partial pooling emprunte à la moyenne.");

    const reponse = container.querySelector('[data-qa-msg="1"]') as HTMLElement;
    selectionner(reponse.firstChild ?? reponse, "partial pooling");
    fireEvent.mouseUp(container.querySelector(".qa-body") as HTMLElement);

    await waitFor(() => expect(screen.getByRole("button", {name:"Add to chat"})).toBeTruthy());
    fireEvent.click(screen.getByRole("button", {name:"Add to chat"}));

    // le champ de la fenêtre porte le passage — rien n'est parti vers le chat
    await waitFor(() => expect(container.querySelector(".qa-ctx")?.textContent).toContain("partial pooling"));

    ask("et donc ?");
    const prompt = lastSent().prompt as string;
    expect(prompt).toContain("Le partial pooling emprunte à la moyenne.");
    expect(prompt).toContain("partial pooling");
  });
});

describe("capture collée", () => {
  // WebKit collait le CHEMIN du fichier en clair dans le champ (capture
  // Thierry 2026-08-31) : le Quick Ask n'écoutait pas le collage d'image.
  function coller(...files: File[]) {
    fireEvent.paste(field(), {
      clipboardData: {
        items: files.map((file) => ({ type: file.type, getAsFile: () => file })),
        getData: () => "",
      },
    });
  }
  const shot = (name = "CleanShot.png") => new File(["x"], name, { type: "image/png" });
  /** Le serveur n'écrit une image que quand l'essai le dit. */
  function serveur() {
    const demandes: { image: File; ecrite: (path: string) => Promise<void>; refusee: (pourquoi: string) => Promise<void> }[] = [];
    const saveImage = (image: File) => new Promise<{ path: string; name: string }>((resolve, reject) => {
      demandes.push({
        image,
        ecrite: (path) => act(async () => resolve({ path, name: path.split("/").pop()! })),
        refusee: (pourquoi) => act(async () => reject(new Error(pourquoi))),
      });
    });
    return { saveImage, demandes };
  }
  beforeEach(() => {
    let count = 0;
    URL.createObjectURL = (file) => `blob:${(file as File).name}#${++count}`;
    URL.revokeObjectURL = () => {};
  });
  const sources = (selector: string) => [...document.querySelectorAll(`${selector} img`)].map((img) => img.getAttribute("src"));
  const vignettes = () => sources(".qa-composer .tile");

  it("transforme le collage en vignettes au lieu d'un chemin dans le champ", () => {
    const { saveImage, demandes } = serveur();
    renderQuickAsk(undefined, undefined, { saveImage });
    coller(shot("a.png"), shot("b.png"));
    expect(vignettes()).toEqual(["blob:a.png#1", "blob:b.png#2"]);
    expect(field().value).toBe("");
    expect(demandes.map(({ image }) => image.name)).toEqual(["a.png", "b.png"]);
  });

  it("la question attend sa capture, puis part avec elle", async () => {
    const { saveImage, demandes } = serveur();
    renderQuickAsk(undefined, undefined, { saveImage });
    coller(shot());
    ask("c'est quoi ce bug ?");
    expect(wsSendMock).not.toHaveBeenCalled();
    expect(field().value).toBe("c'est quoi ce bug ?");
    expect(document.querySelector(".tile")?.getAttribute("aria-busy")).toBe("true");

    await demandes[0].ecrite("/tmp/pasted/shot.png");
    expect(wsSendMock).toHaveBeenCalledTimes(1);
    const prompt = wsSendMock.mock.calls[0][0].prompt as string;
    expect(prompt).toContain("c'est quoi ce bug ?");
    expect(prompt).toContain("/tmp/pasted/shot.png");
    // la consigne « n'ouvre pas de fichiers » interdirait le seul fichier utile
    expect(prompt).not.toContain("N\u2019ouvre pas de fichiers");
    expect(vignettes()).toEqual([]);
    expect(field().value).toBe("");
    expect(sources('[data-qa-msg="0"]')).toEqual(["blob:CleanShot.png#1"]);
  });

  it("une capture refusée dit pourquoi, et laisse la question dans le champ", async () => {
    const { saveImage, demandes } = serveur();
    renderQuickAsk(undefined, undefined, { saveImage });
    coller(shot());
    ask("c'est quoi ce bug ?");
    await demandes[0].refusee("Le disque est plein.");
    expect(wsSendMock).not.toHaveBeenCalled();
    expect(vignettes()).toEqual([]);
    expect(screen.getByRole("alert").textContent).toBe(t("app.image-refused", { reason: "Le disque est plein." }));
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(wsSendMock).toHaveBeenCalledTimes(1);
  });

  it("repliée pendant l'attente, la fenêtre envoie quand même la question", async () => {
    const { saveImage, demandes } = serveur();
    const { rerender } = renderQuickAsk(undefined, undefined, { saveImage });
    coller(shot());
    ask("c'est quoi ce bug ?");
    rerender({ minimized: true });
    await demandes[0].ecrite("/tmp/pasted/shot.png");
    expect(wsSendMock).toHaveBeenCalledTimes(1);
  });
});

describe("injection dans le chat", () => {
  // Injecter fermait la fenêtre, et l'ouverture suivante repartait à neuf : la
  // conversation dont on venait de se servir disparaissait (signalé
  // 2026-08-31). Elle se replie désormais, et ⚡ / ⌥⌘K la ramène intacte.
  it("replie la fenêtre au lieu de la fermer, et garde la conversation", async () => {
    const onInject = vi.fn();
    const onMinimize = vi.fn();
    const onClose = vi.fn();
    renderQuickAsk(undefined, undefined, { onInject, onMinimize, onClose });
    exchange("explique", "La réponse utile.");
    fireEvent.click(screen.getByText("Inject into chat"));
    expect(onInject).toHaveBeenCalledWith("La réponse utile.");
    expect(onMinimize).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("historique", () => {
  const RECENTS = "atelier-studio.qaRecents";
  function recents() { return JSON.parse(localStorage.getItem(RECENTS) ?? "[]"); }

  // « Nouvelle question » promettait « l'ancienne reste dans les récents »
  // (commit fcdb52af) sans jamais l'archiver.
  it("une nouvelle question archive la conversation, et garde le brouillon", () => {
    renderQuickAsk();
    exchange();
    fireEvent.change(field(), { target: { value: "autre chose" } });
    fireEvent.click(button(t("qa.clear")));
    expect(recents()).toHaveLength(1);
    expect(recents()[0].msgs[0].text).toBe("pourquoi ?");
    expect(document.querySelector("[data-qa-msg]")).toBeNull();
    expect(field().value).toBe("autre chose");
  });

  it("revenir à une question récente n'efface pas celle qu'on quitte", async () => {
    const twoHours = 2 * 3600e3;
    localStorage.setItem(RECENTS, JSON.stringify([
      { qaId: "ancienne", ts: Date.now() - twoHours, msgs: [{ role: "user", text: "Une vieille question" }, { role: "assistant", text: "Sa réponse" }] },
    ]));
    renderQuickAsk();
    exchange();
    fireEvent.click(button(t("qa.recents")));
    const item = await screen.findByRole("menuitem", { name: /Une vieille question/ });
    expect(item.textContent).toContain(agoText(Date.now() - twoHours));
    fireEvent.click(item);
    await waitFor(() => expect(document.querySelector(".qa-body")?.textContent).toContain("Sa réponse"));
    expect(recents().map((recent: { qaId: string }) => recent.qaId)).toHaveLength(2);
    // la suite reprend CETTE conversation
    expect(ask("et depuis ?")).toBe("ancienne");
  });

  // Thierry minimise ou ferme la fenêtre sans jamais passer par close() :
  // sans archivage au démontage, l'historique restait vide À VIE (ui.json du
  // 2026-08-26 : qaSelection et qaBox présents, qaRecents absent).
  it("archive la conversation quand la fenêtre disparaît", () => {
    const { unmount } = renderQuickAsk();
    exchange();
    expect(recents()).toHaveLength(0);
    unmount();
    expect(recents()).toHaveLength(1);
  });

  it("laisse la réponse accessible si les récents ne peuvent pas être sauvegardés", () => {
    const onClose = vi.fn();
    renderQuickAsk(undefined, undefined, { onClose });
    exchange("À garder", "Très important");
    localStorage.setItem(RECENTS, "{");
    fireEvent.click(button(t("qa.clear")));
    expect(document.querySelector(".qa-body")?.textContent).toContain("Très important");
    expect(screen.getByText(t("qa.archive-unavailable"))).toBeInTheDocument();
    fireEvent.click(button(t("action.close")));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(button(t("qa.discard")));
    expect(onClose).toHaveBeenCalledOnce();
    expect(localStorage.getItem(RECENTS)).toBe("{");
    localStorage.removeItem(RECENTS);
  });

  it("n'archive rien tant qu'aucune réponse n'est arrivée", () => {
    const { unmount } = renderQuickAsk();
    ask("sans réponse");
    unmount();
    expect(recents()).toHaveLength(0);
  });
});

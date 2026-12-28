// Caractérisation du composer (plan 015, slice 5) : raccourcis d'envoi,
// composition IME, suggestions, stop pendant un run, suppression d'attachment.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

import Chat from "../Chat";
import { renderUi, resetTestState } from "../../test/render";
import { FIXED_TS, makeCapabilities, makeProviderInfo } from "../../test/fixtures";
import { t } from "../../lib/i18n";
import type { AgentEvent } from "../../lib/ws";
import { buildAnnotationBlock, type Mark } from "../../lib/annotations";
import { splitModelLabel } from "../../lib/modelCatalog";

function chatProps(over: Partial<Parameters<typeof Chat>[0]> = {}): Parameters<typeof Chat>[0] {
  return {
    events: [], workingSince: null, commands: [], files: [], recentFiles: [],
    zoteroItems: [], injectText: null, onInjected: vi.fn(), attachments: [],
    onRemoveAttachment: vi.fn(), onQuote: vi.fn(), threadId: "thread-A",
    onPasteImage: vi.fn(), onPasteText: vi.fn(), onStop: vi.fn(),
    layout: "chat", onToggleExpand: vi.fn(), usage: null, onRevert: vi.fn(),
    onFork: vi.fn(), onEditSend: vi.fn(), onNewChat: vi.fn(), onOpenProject: vi.fn(),
    highlights: [],
    defaults: { defaultProvider: "claude", defaultModel: {}, defaultEffort: {}, defaultPermissionMode: "bypassPermissions" },
    pins: [], onStylePin: vi.fn(), onTogglePin: vi.fn(), disabled: false, onSubmit: vi.fn(),
    ...over,
  };
}

function openModelPicker() {
  if (!document.querySelector(".ef-model-link")) {
    fireEvent.click(document.querySelector(".model-pick .mp-model") as HTMLButtonElement);
  }
  const link = document.querySelector(".ef-model-link");
  if (link) fireEvent.click(link);
}

const ta = () => document.querySelector(".composer textarea") as HTMLTextAreaElement;

beforeEach(resetTestState);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("composer — caractérisation", () => {
  it("envoie un contexte galerie seul et conserve le brouillon", () => {
    const onSubmit = vi.fn(), send = vi.fn();
    renderUi(<Chat {...chatProps({ onSubmit })} />);
    fireEvent.change(ta(), { target: { value: "Une demande encore en préparation" } });
    act(() => document.querySelector("form.composer")!.dispatchEvent(
      new CustomEvent("atelier-submit-context", { detail: { send } })));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBe("claude");
    expect(send.mock.calls[0][4]).toBe("steer");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(ta().value).toBe("Une demande encore en préparation");
  });

  it("Enter envoie (prompt + provider/mode), Shift+Enter ne soumet pas", () => {
    const onSubmit = vi.fn();
    renderUi(<Chat {...chatProps({ onSubmit })} />);

    fireEvent.change(ta(), { target: { value: "analyse l'albédo" } });
    fireEvent.keyDown(ta(), { key: "Enter", shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.keyDown(ta(), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const [prompt, provider, , , permissionMode, mode] = onSubmit.mock.calls[0];
    expect(prompt).toBe("analyse l'albédo");
    expect(provider).toBe("claude");
    expect(permissionMode).toBe("bypassPermissions");
    expect(mode).toBe("steer");
    expect(ta().value).toBe(""); // champ vidé après envoi
  });

  it("un envoi refusé garde le texte dans le champ", () => {
    const onSubmit = vi.fn(() => false);
    renderUi(<Chat {...chatProps({ onSubmit })} />);
    fireEvent.change(ta(), { target: { value: "analyse l'albédo" } });
    fireEvent.keyDown(ta(), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(ta().value).toBe("analyse l'albédo");
  });

  it("IME : Enter pendant une composition (isComposing) N'ENVOIE PAS", () => {
    const onSubmit = vi.fn();
    renderUi(<Chat {...chatProps({ onSubmit })} />);

    fireEvent.change(ta(), { target: { value: "こんにちは" } });
    // Enter de validation du candidat IME : keydown avec isComposing=true
    fireEvent.keyDown(ta(), { key: "Enter", isComposing: true });
    expect(onSubmit).not.toHaveBeenCalled();

    // Enter réel après composition
    fireEvent.keyDown(ta(), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("Échap pendant un run déclenche Stop (sans toucher au texte)", () => {
    const onStop = vi.fn();
    renderUi(<Chat {...chatProps({ workingSince: FIXED_TS, onStop })} />);
    fireEvent.change(ta(), { target: { value: "brouillon en cours" } });
    fireEvent.keyDown(ta(), { key: "Escape" });
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(ta().value).toBe("brouillon en cours");
  });

  it("suggestions : Enter applique la suggestion au lieu d'envoyer", () => {
    const onSubmit = vi.fn();
    renderUi(<Chat {...chatProps({ onSubmit, commands: [{ name: "recherche", source: "user" }] })} />);

    fireEvent.change(ta(), { target: { value: "/rech" } });
    expect(document.querySelector(".suggest")).toBeTruthy();

    fireEvent.keyDown(ta(), { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(ta().value).toContain("/recherche");
  });

  it.each(["mouse", "keyboard"])("joindre un dossier (%s) ferme les suggestions et retire le token", (interaction) => {
    const onAttachFolder = vi.fn();
    const onSubmit = vi.fn();
    renderUi(<Chat {...chatProps({
      onAttachFolder, onSubmit,
      files: ["documentation/methodes/ERA5.md", "documentation/methodes/PIPELINE.md"],
    })} />);
    fireEvent.change(ta(), { target: { value: "Analyse @method" } });
    if (interaction === "mouse") {
      fireEvent.mouseDown(screen.getAllByRole("option")[0]);
    } else {
      fireEvent.keyDown(ta(), { key: "Enter" });
    }
    expect(onAttachFolder).toHaveBeenCalledExactlyOnceWith("documentation/methodes");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(ta().value).toBe("Analyse ");
    expect(screen.queryByRole("listbox", { name: "Suggestions" })).toBeNull();
  });

  it("« @ » ne liste un fichier récent qu'une fois, et la première rangée est la choisie", () => {
    renderUi(<Chat {...chatProps({
      files: ["figures/carte.png", "figures/fig1.png", "notes/fig-notes.md"],
      recentFiles: ["figures/fig1.png"],
    })} />);
    const rows = () => screen.getAllByRole("option").map((row) => row.textContent);
    fireEvent.change(ta(), { target: { value: "@" } });
    expect(rows().filter((row) => row?.startsWith("fig1.png"))).toHaveLength(1);
    fireEvent.change(ta(), { target: { value: "@fig" } });
    expect(rows()).toEqual(["figures", "fig1.pngfigures", "fig-notes.mdnotes", "carte.pngfigures"]);
    expect(screen.getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
  });

  it("« @ » suit un nom accentué, dans le menu comme dans la pilule", () => {
    // un nom écrit par le Mac : « é » = « e » suivi de son accent
    const summer = "données/bilan_été.csv".normalize("NFD");
    renderUi(<Chat {...chatProps({ files: ["données/bilan_hiver.csv", summer] })} />);
    fireEvent.change(ta(), { target: { value: "@été" } });
    expect(screen.getAllByRole("option").map((row) => row.textContent?.normalize())).toEqual(["bilan_été.csvdonnées"]);
    fireEvent.change(ta(), { target: { value: `voir @${summer} ` } });
    expect(document.querySelector(".at-mention")?.textContent?.normalize()).toBe("@bilan_été.csv");
  });

  it("« / » range les commandes d'Atelier avant les compétences, sous leur titre", () => {
    renderUi(<Chat {...chatProps({ commands: [
      { name: "albedo", source: "user" }, { name: "figures", source: "project" }, { name: "plan", source: "builtin" },
    ] })} />);
    fireEvent.change(ta(), { target: { value: "/" } });
    expect([...document.querySelectorAll(".suggest > li")].map((row) => row.textContent)).toEqual([
      "Commands", "/planPlan before acting", "Project skills", "/figures", "My skills", "/albedo",
    ]);
  });

  it("« / » demande ses commandes à l'agent, une fois par ouverture, et les range sous son nom", () => {
    const onSlashMenu = vi.fn();
    renderUi(<Chat {...chatProps({
      onSlashMenu, threadProvider: "opencode",
      defaults: { defaultProvider: "opencode", defaultModel: {}, defaultEffort: {}, defaultPermissionMode: "bypassPermissions" },
      providers: [makeProviderInfo({ id: "opencode", label: "OpenCode", capabilities: makeCapabilities({ compact: false, skills: false }) })],
      commands: [
        { name: "clear", source: "builtin" }, { name: "essai", source: "project" },
        { name: "compact", source: "opencode" }, { name: "essai", source: "opencode", description: "Un essai" },
      ],
    })} />);
    expect(onSlashMenu).not.toHaveBeenCalled();
    fireEvent.change(ta(), { target: { value: "/" } });
    expect([...document.querySelectorAll(".suggest > li")].map((row) => row.textContent)).toEqual([
      "Commands", "/clearStart again with an empty context", "OpenCode", "/compactSummarize the chat to free up context", "/essaiUn essai",
    ]);
    fireEvent.change(ta(), { target: { value: "/es" } });
    expect(onSlashMenu.mock.calls).toEqual([["opencode"]]);
    fireEvent.change(ta(), { target: { value: "" } });
    fireEvent.change(ta(), { target: { value: "/" } });
    expect(onSlashMenu).toHaveBeenCalledTimes(2);
  });

  it("@Agent apparaît avant les références et s'insère au clavier", () => {
    const onSubmit = vi.fn();
    renderUi(<Chat {...chatProps({
      onSubmit,
      agentProviders: [{ id: "codex", label: "Codex" }],
      files: ["codex-notes.md"],
    })} />);

    fireEvent.change(ta(), { target: { value: "@co" } });
    const options = screen.getAllByRole("option");
    expect(options[0].textContent).toContain("@Codex");
    fireEvent.keyDown(ta(), { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(ta().value).toBe("@Codex ");

    fireEvent.change(ta(), { target: { value: "@Codex vérifie cette décision" } });
    fireEvent.keyDown(ta(), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith(
      "@Codex vérifie cette décision",
      "claude",
      expect.any(String),
      expect.any(String),
      "bypassPermissions",
      "steer",
      false,
    );
  });

  it("/model ouvre le sélecteur sans envoyer de prompt", () => {
    const onSubmit = vi.fn();
    renderUi(<Chat {...chatProps({
      onSubmit,
      threadProvider: "codex",
      providers: [makeProviderInfo({ id: "codex", label: "Codex", models: ["gpt-5.5"], defaultModel: "gpt-5.5" })],
    })} />);
    fireEvent.change(ta(), { target: { value: "/model" } });
    fireEvent.keyDown(ta(), { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.querySelector(".model-menu")).toBeTruthy();
  });

  it("/plan avec argument envoie le prompt en mode plan", () => {
    const onSubmit = vi.fn();
    renderUi(<Chat {...chatProps({ onSubmit, threadProvider: "codex" })} />);
    fireEvent.change(ta(), { target: { value: "/plan vérifie le protocole" } });
    fireEvent.keyDown(ta(), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith(
      "vérifie le protocole",
      "codex",
      expect.any(String),
      expect.any(String),
      "plan",
      "steer",
      false,
    );
  });

  it("attachments : une tuile par pièce et suppression accessible", () => {
    const onRemoveAttachment = vi.fn();
    renderUi(<Chat {...chatProps({
      onRemoveAttachment,
      attachments: [
        { name: "fig3_spatial.svg", lines: null, text: "…" },
        { name: "notes.md", lines: "12", text: "…" },
      ],
    })} />);

    expect(screen.getByText("fig3_spatial")).toBeTruthy();
    expect(screen.getByText("notes")).toBeTruthy();

    expect(document.querySelectorAll(".context-tiles .tile").length).toBe(2);
    const removeButtons = screen.getAllByRole("button", {
      name: new RegExp(`^${t("action.remove")} `),
    });
    expect(removeButtons.length).toBe(2);
    act(() => { removeButtons[0].click(); });
    expect(onRemoveAttachment).toHaveBeenCalledWith(0);
  });

  it("annotation seule : le bouton envoie le contexte sans exiger de texte", () => {
    const onSubmit = vi.fn();
    renderUi(<Chat {...chatProps({
      onSubmit,
      attachments: [{
        name: "fig1_evidence_ngeo_preview.png",
        lines: null,
        text: "Annotation de figure : vérifier la légende du panneau A.",
      }],
    })} />);

    const send = screen.getByTitle(t("action.send"));
    expect((send as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(send);

    expect(onSubmit).toHaveBeenCalledWith(
      "",
      "claude",
      expect.any(String),
      expect.any(String),
      "bypassPermissions",
      "steer",
      false,
    );
  });

  it("un passage annoté part avec un message, objectif Codex compris, jamais avec une commande", () => {
    const mark = { text: "seuil hypsométrique", kind: "an", note: "à quelle altitude ?" };
    localStorage.setItem("atelier-studio.marks.fil-annote", JSON.stringify([mark]));
    const onSubmit = vi.fn();
    renderUi(<Chat {...chatProps({
      onSubmit, threadId: "fil-annote", threadProvider: "codex",
      defaults: { defaultProvider: "codex", defaultModel: {}, defaultEffort: {}, defaultPermissionMode: "bypassPermissions" },
    })} />);
    const submitted = (text: string) => {
      fireEvent.change(ta(), { target: { value: text } });
      fireEvent.submit(ta().closest("form")!);
      return onSubmit.mock.lastCall![0];
    };
    for (const command of ["/compact", "/clear", "/goal clear"]) expect(submitted(command)).toBe(command);
    // elle attend toujours le message suivant
    expect(document.querySelector(".context-tiles .tile")).toBeTruthy();
    for (const message of ["Précise.", "/goal Finir le chapitre"]) {
      expect(submitted(message)).toBe(`${buildAnnotationBlock([mark as Mark])}\n\n${message}`);
    }
  });

  it("annotation seule pendant un tour : propose Queue et Enter la met en file", () => {
    const onSubmit = vi.fn();
    renderUi(<Chat {...chatProps({
      onSubmit,
      workingSince: FIXED_TS,
      attachments: [{
        name: "fig1_evidence_ngeo_preview.png",
        lines: null,
        text: "Annotation de figure : vérifier la légende du panneau A.",
      }],
      providers: [makeProviderInfo({
        id: "claude",
        label: "Claude",
        capabilities: makeCapabilities({ queue: true, steering: true }),
      })],
    })} />);

    expect(document.querySelector(".composer .send.stop")).toBeNull();
    expect(document.querySelector(".composer .send.follow-up-queue")).toBeTruthy();
    fireEvent.keyDown(ta(), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith(
      "",
      "claude",
      expect.any(String),
      expect.any(String),
      "bypassPermissions",
      "queue",
      false,
    );
  });

  it("disabled : la zone de saisie est inerte", () => {
    renderUi(<Chat {...chatProps({ disabled: true })} />);
    expect(ta().disabled).toBe(true);
  });

  it("la première ligne ne réécrit pas la hauteur du champ à chaque caractère", () => {
    renderUi(<Chat {...chatProps()} />);
    const field = ta();
    Object.defineProperties(field, {
      clientHeight: {value: 24, configurable: true},
      scrollHeight: {value: 25, configurable: true},
    });
    const changes = new MutationObserver(() => {});
    changes.observe(field.parentElement!, {subtree: true, attributes: true, attributeFilter: ["style"]});
    for (const value of ["u", "un", "une"]) fireEvent.change(field, {target: {value}});
    expect(changes.takeRecords()).toHaveLength(0);
    changes.disconnect();
    Object.defineProperty(field, "scrollHeight", {value: 48, configurable: true});
    fireEvent.change(field, {target: {value: "une\nsuite"}});
    expect(field.style.height).toBe("48px");
    Object.defineProperty(field, "scrollHeight", {value: 24, configurable: true});
    fireEvent.change(field, {target: {value: "une"}});
    expect(field.style.height).toBe("");
  });

  it("auto-resize : suit le contenu puis plafonne à 220 px avec scroll", () => {
    renderUi(<Chat {...chatProps()} />);
    Object.defineProperty(ta(), "scrollHeight", { value: 96, configurable: true });
    fireEvent.change(ta(), { target: { value: "une ligne assez longue" } });
    expect(ta().style.height).toBe("96px");
    expect(ta().style.overflowY).toBe("");

    Object.defineProperty(ta(), "scrollHeight", { value: 320, configurable: true });
    fireEvent.change(ta(), { target: { value: "un contenu encore plus long" } });
    expect(ta().style.height).toBe("220px");
    expect(ta().style.overflowY).toBe("auto");
    expect(ta().scrollTop).toBe(320);
    expect((document.querySelector(".ta-backdrop") as HTMLElement).scrollTop).toBe(320);
  });

  it("backdrop : colore les mentions et reste synchronisé au scroll", () => {
    renderUi(<Chat {...chatProps({ commands: [{ name: "recherche", source: "user" }] })} />);
    fireEvent.change(ta(), { target: { value: "/recherche @src/App.tsx" } });
    const backdrop = document.querySelector(".ta-backdrop") as HTMLElement;
    expect(ta().className).toContain("tw:px-0");
    expect(ta().className).toContain("tw:py-0");
    expect(backdrop.textContent).toContain("/recherche");
    expect(backdrop.textContent).toContain("App.tsx");
    expect(backdrop.querySelector(".slash-cmd-inline")).toBeTruthy();
    expect(backdrop.querySelector(".at-mention")).toBeTruthy();
    ta().scrollTop = 48;
    fireEvent.scroll(ta());
    expect(backdrop.scrollTop).toBe(48);
  });

  it("Option+Entrée ouvre Quick Ask avec le brouillon sans soumettre", () => {
    const onSubmit = vi.fn();
    const onQuickAsk = vi.fn();
    window.addEventListener("quick-ask-open", onQuickAsk);
    renderUi(<Chat {...chatProps({ onSubmit })} />);
    fireEvent.change(ta(), { target: { value: "question rapide" } });
    fireEvent.keyDown(ta(), { key: "Enter", altKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onQuickAsk).toHaveBeenCalledTimes(1);
    expect((onQuickAsk.mock.calls[0][0] as CustomEvent).detail).toEqual({ draft: "question rapide" });
    window.removeEventListener("quick-ask-open", onQuickAsk);
  });

  it("collage long : crée un contexte compact au lieu de gonfler le textarea", () => {
    const onPasteText = vi.fn();
    renderUi(<Chat {...chatProps({ onPasteText })} />);
    const pasted = "x".repeat(1000);
    fireEvent.paste(ta(), {
      clipboardData: { items: [], getData: (type: string) => type === "text/plain" ? pasted : "" },
    });
    expect(onPasteText).toHaveBeenCalledWith(pasted);
    expect(ta().value).toBe("");
  });

  it("collage image : transmet l'image au contexte", () => {
    const onPasteImage = vi.fn();
    const image = new File(["png"], "capture.png", { type: "image/png" });
    renderUi(<Chat {...chatProps({ onPasteImage })} />);
    fireEvent.paste(ta(), {
      clipboardData: { items: [{ type: "image/png", getAsFile: () => image }], getData: () => "" },
    });
    expect(onPasteImage.mock.calls).toEqual([[image]]);
  });

  it("collage d'un tableur : le texte des cellules, pas leur portrait", () => {
    const onPasteImage = vi.fn();
    renderUi(<Chat {...chatProps({ onPasteImage })} />);
    const cells: Record<string, string> = { "text/plain": "2012\t0.41", "text/html": "<table><tr><td>2012</td><td>0.41</td></tr></table>" };
    const allowed = fireEvent.paste(ta(), {
      clipboardData: {
        items: [{ type: "image/png", getAsFile: () => new File(["png"], "image.png", { type: "image/png" }) }],
        getData: (type: string) => cells[type] ?? "",
      },
    });
    expect(onPasteImage).not.toHaveBeenCalled();
    expect(allowed).toBe(true); // le champ colle lui-même le texte
  });
});

// Plan 025, step 9 : catalogue et capabilities server-authoritative — les ids
// de modèles viennent du sidecar (info.models) et le composer ne montre que
// les contrôles supportés par capabilities.
describe("composer — catalogue et capabilities sidecar (plan 025, step 9)", () => {
  function openClaudeModelList(claudeModels: string[]) {
    renderUi(<Chat {...chatProps({
      defaults: { defaultProvider: "claude", defaultModel: {}, defaultEffort: {}, defaultPermissionMode: "bypassPermissions" },
      threadProvider: "claude",
      providers: [makeProviderInfo({ models: claudeModels })],
    })} />);
    openModelPicker();
  }

  it("ouvre la liste du provider courant dès le premier clic", () => {
    renderUi(<Chat {...chatProps({
      defaults: { defaultProvider: "codex", defaultModel: { codex: "gpt-5.6" }, defaultEffort: { codex: "medium" }, defaultPermissionMode: "bypassPermissions" },
      providers: [makeProviderInfo({
        id: "codex", label: "Codex", models: ["gpt-5.6"], defaultModel: "gpt-5.6",
        efforts: ["minimal", "low", "medium", "high", "xhigh", "max"],
      })],
    })} />);
    openModelPicker();
    const modelList = document.querySelector(".model-list") as HTMLElement;
    expect(modelList).toBeTruthy();
    // le titre du panneau répète le modèle en vigueur : on vise la liste
    expect(within(modelList.querySelector(".model-options") as HTMLElement).getByText("gpt-5.6")).toBeTruthy();
    expect(within(modelList).getByText("Codex")).toBeTruthy();
    expect(modelList.textContent).not.toContain("Default model");
    expect(modelList.textContent).not.toContain("CLI default");
    expect(document.querySelector(".model-provider-tabs")).toBeNull();
  });

  it("restaure le modèle et l'effort propres à chaque chat", async () => {
    const defaults = {
      defaultProvider: "codex",
      defaultModel: { codex: "gpt-5.6-sol" },
      defaultEffort: { codex: "medium" },
      defaultPermissionMode: "bypassPermissions",
    };
    const providers = [makeProviderInfo({
      id: "codex", label: "Codex",
      models: ["gpt-5.6-sol", "gpt-5.5"], defaultModel: "gpt-5.6-sol",
      efforts: ["low", "medium", "high"],
    })];
    localStorage.setItem("atelier-studio.modelSel.thread:thread-A", JSON.stringify({
      provider: "codex", model: "gpt-5.6-sol", effort: "medium", permissionMode: "bypassPermissions",
    }));
    localStorage.setItem("atelier-studio.modelSel.thread:thread-B", JSON.stringify({
      provider: "codex", model: "gpt-5.5", effort: "high", permissionMode: "bypassPermissions",
    }));

    const view = renderUi(<Chat {...chatProps({ threadId: "thread-A", threadProvider: "codex", defaults, providers })} />);
    const modelButton = () => document.querySelector(".model-pick .mp-btn") as HTMLButtonElement;
    const effortButton = () => document.querySelector(".effort-pick .mp-effort") as HTMLButtonElement;
    await waitFor(() => expect(modelButton().textContent).toContain("GPT-5.6 Sol"));
    expect(effortButton().textContent).toContain("Medium");

    view.rerender(<Chat {...chatProps({ threadId: "thread-B", threadProvider: "codex", defaults, providers })} />);
    await waitFor(() => expect(modelButton().textContent).toContain("GPT-5.5"));
    expect(effortButton().textContent).toContain("High");

    view.rerender(<Chat {...chatProps({ threadId: "thread-A", threadProvider: "codex", defaults, providers })} />);
    await waitFor(() => expect(modelButton().textContent).toContain("GPT-5.6 Sol"));
    expect(effortButton().textContent).toContain("Medium");
  });

  it("mémorise un choix après un rafraîchissement identique du catalogue puis un aller-retour entre chats", async () => {
    const defaults = { defaultProvider: "codex", defaultModel: { codex: "gpt-5.6-sol" },
      defaultEffort: { codex: "medium" }, defaultPermissionMode: "bypassPermissions" };
    const providers = [makeProviderInfo({ id: "codex", label: "Codex",
      models: ["gpt-5.6-sol", "gpt-5.5"], defaultModel: "gpt-5.6-sol", efforts: ["low", "medium", "high"] })];
    const props = chatProps({ threadProvider: "codex", defaults, providers });
    const view = renderUi(<Chat {...props} />);
    const button = () => document.querySelector(".model-pick .mp-btn") as HTMLButtonElement;
    await waitFor(() => expect(button().textContent).toContain("GPT-5.6 Sol"));
    // Réponse providers/settings fraîche mais identique : aucun setState de
    // sélection ne change de valeur, contrairement au premier chargement.
    const refreshed = { ...props, providers: [...providers], defaults: { ...defaults } };
    view.rerender(<Chat {...refreshed} />);
    openModelPicker();
    fireEvent.click(within(document.querySelector(".model-list") as HTMLElement)
      .getByRole("menuitemradio", { name: "GPT-5.5" }));
    await waitFor(() => expect(button().textContent).toContain("GPT-5.5"));
    view.rerender(<Chat {...refreshed} threadId="thread-B" />);
    await waitFor(() => expect(button().textContent).toContain("GPT-5.6 Sol"));
    view.rerender(<Chat {...refreshed} threadId="thread-A" />);
    await waitFor(() => expect(button().textContent).toContain("GPT-5.5"));
    fireEvent.change(ta(), { target: { value: "continue" } });
    fireEvent.keyDown(ta(), { key: "Enter" });
    expect(props.onSubmit).toHaveBeenCalledWith("continue", "codex", "gpt-5.5", "medium", "bypassPermissions", "steer", false);
  });

  it("un modèle présent dans info.models apparaît sans modification frontend", () => {
    openClaudeModelList(["claude-fable-5", "claude-nova-6-preview"]);
    // id inconnu du front : affiché tel quel, directement depuis le catalogue
    expect(screen.getByText("claude-nova-6-preview")).toBeTruthy();
    // id connu : libellé lisible (BUILTIN_MODEL_LABELS reste une map id→label)
    expect(within(document.querySelector(".model-options") as HTMLElement).getByText("Fable 5")).toBeTruthy();
  });

  it("sélectionner n'importe quel modèle Claude active 1M par défaut", async () => {
    renderUi(<Chat {...chatProps({
      defaults: {
        defaultProvider: "claude",
        defaultModel: { claude: "claude-sonnet-5[1m]" },
        defaultEffort: { claude: "xhigh" },
        defaultPermissionMode: "bypassPermissions",
      },
      threadProvider: "claude",
      providers: [makeProviderInfo({
        models: ["claude-fable-5", "claude-opus-4-8", "claude-sonnet-5"],
        defaultModel: "claude-sonnet-5[1m]",
        efforts: ["low", "medium", "high", "xhigh", "max"],
      })],
    })} />);
    const button = document.querySelector(".model-pick .mp-btn") as HTMLButtonElement;
    const effortButton = document.querySelector(".effort-pick .mp-effort") as HTMLButtonElement;
    openModelPicker();
    fireEvent.click(screen.getByText("Opus 4.8"));
    await waitFor(() => expect(button.textContent).toContain("Opus 4.8 · 1M"));
    expect(effortButton.textContent).toContain("Extra High");
  });

  it("un modèle absent du catalogue n'apparaît pas (la liste hardcodée ne ressuscite pas)", () => {
    openClaudeModelList(["claude-fable-5"]);
    // claude-opus-4-8 / « Opus 4.8 » étaient dans l'ancienne liste MODELS
    expect(screen.queryByText("Opus 4.8")).toBeNull();
    expect(screen.queryByText("claude-opus-4-8")).toBeNull();
    expect(screen.queryByText("Sonnet 5")).toBeNull();
  });

  it("provider sans permissionModes : pas de sélecteur de permission", () => {
    renderUi(<Chat {...chatProps({
      defaults: { defaultProvider: "opencode", defaultModel: {}, defaultEffort: {}, defaultPermissionMode: "bypassPermissions" },
      providers: [makeProviderInfo({
        id: "opencode", label: "OpenCode", models: ["opencode/big-pickle"], defaultModel: "opencode/big-pickle",
        efforts: ["minimal", "low", "medium", "high", "xhigh", "max"],
        capabilities: makeCapabilities({ permissions: false, permissionModes: [] }),
      })],
    })} />);
    expect(document.querySelector(".composer-bar .custom-select")).toBeNull();
  });

  it("claude avec permissionModes : sélecteur listant exactement les 4 modes", () => {
    renderUi(<Chat {...chatProps({ providers: [makeProviderInfo()] })} />);
    const trigger = document.querySelector(".composer-bar .custom-select-trigger") as HTMLButtonElement;
    expect(trigger).toBeTruthy();
    fireEvent.click(trigger);
    const options = [...document.querySelectorAll(".composer-bar .custom-select-option .custom-select-option-label")]
      .map((el) => el.textContent);
    expect(options).toEqual(["Full access", "Accept edits", "Ask (default)", "Plan mode"]);
    // chaque tuile dit ce que le mode autorise (variante C, 2026-11-09)
    expect(document.querySelectorAll(".composer-bar .custom-select-option-desc")).toHaveLength(4);
  });

  it("filtre commandes, skills et mentions plugin avec la matrice du provider", () => {
    const visualizeSkill = {
      name: "visualize",
      path: "skills/visualize/SKILL.md",
      type: "skill" as const,
      enabled: true,
      description: "Créer une visualisation",
    };
    const plugin = {
      id: "visualize",
      name: "visualize",
      displayName: "Visualize",
      description: "Créer une visualisation",
      enabled: true,
      skills: [visualizeSkill],
      primarySkill: visualizeSkill,
    };
    const common = {
      commands: [
        { name: "plugins", source: "builtin" },
        { name: "status", source: "builtin" },
        { name: "recherche", source: "user" },
      ],
      plugins: [plugin],
    };
    const view = renderUi(<Chat {...chatProps({
      ...common,
      threadProvider: "opencode",
      defaults: { defaultProvider: "opencode", defaultModel: {}, defaultEffort: {}, defaultPermissionMode: "bypassPermissions" },
      providers: [makeProviderInfo({
        id: "opencode", label: "OpenCode", capabilities: makeCapabilities({
          permissions: false, permissionModes: [], plugins: false, skills: false,
        }),
      })],
    })} />);
    fireEvent.change(ta(), { target: { value: "/" } });
    expect(screen.getByText("/status")).toBeTruthy();
    expect(screen.queryByText("/plugins")).toBeNull();
    expect(screen.queryByText("/recherche")).toBeNull();
    fireEvent.change(ta(), { target: { value: "@vis" } });
    expect(screen.queryByText("@visualize")).toBeNull();

    view.rerender(<Chat {...chatProps({
      ...common,
      threadProvider: "codex",
      defaults: { defaultProvider: "codex", defaultModel: {}, defaultEffort: {}, defaultPermissionMode: "bypassPermissions" },
      providers: [makeProviderInfo({
        id: "codex", label: "Codex", capabilities: makeCapabilities({ plugins: true, skills: true }),
      })],
    })} />);
    fireEvent.change(ta(), { target: { value: "/plug" } });
    expect(screen.getByText("/plugins")).toBeTruthy();
    fireEvent.change(ta(), { target: { value: "@vis" } });
    expect(screen.getByText("@visualize")).toBeTruthy();
  });
});

// Plan 020, étape 1 : contrats supplémentaires à préserver pendant la
// réorganisation de la barre (une seule action primaire, effort en popover).
describe("composer — caractérisation complémentaire (plan 020)", () => {
  it("change de modèle sans quitter le provider du fil", () => {
    const onSubmit = vi.fn();
    renderUi(<Chat {...chatProps({
      defaults: { defaultProvider: "codex", defaultModel: { codex: "gpt-5.5" }, defaultEffort: {}, defaultPermissionMode: "bypassPermissions" },
      threadProvider: "codex",
      onSubmit,
      providers: [
        makeProviderInfo({ models: ["claude-fable-5", "claude-sonnet-5"] }),
        makeProviderInfo({ id: "codex", label: "Codex", models: ["gpt-5.5", "gpt-5.6"], defaultModel: "gpt-5.5" }),
      ],
    })} />);
    const btn = () => document.querySelector(".model-pick .mp-btn") as HTMLButtonElement;
    openModelPicker();
    expect(document.querySelector(".model-provider-tabs")).toBeNull();
    expect(screen.queryByText("Claude")).toBeNull();
    fireEvent.click(screen.getByText("gpt-5.6"));
    expect(btn().textContent).toContain("gpt-5.6");

    fireEvent.change(ta(), { target: { value: "continue avec Codex" } });
    fireEvent.submit(ta().closest("form")!);
    expect(onSubmit).toHaveBeenCalledWith(
      "continue avec Codex", "codex", "gpt-5.6", expect.any(String), "bypassPermissions", "steer", false,
    );
  });

  it("affiche le modèle Codex configuré sans pseudo-option défaut même si le catalogue est absent", () => {
    renderUi(<Chat {...chatProps({
      defaults: {
        defaultProvider: "claude",
        defaultModel: { claude: "claude-sonnet-5", codex: "gpt-5.6-sol" },
        defaultEffort: { codex: "medium" },
        defaultPermissionMode: "bypassPermissions",
      },
      threadProvider: "codex",
      providers: [],
    })} />);
    const btn = () => document.querySelector(".model-pick .mp-btn") as HTMLButtonElement;
    expect(btn().textContent).toContain("GPT-5.6 Sol");
    openModelPicker();
    expect(screen.getByRole("menuitemradio", { name: "GPT-5.6 Sol" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByText(/Default model/)).toBeNull();
  });

  it("pendant un run sans texte : le bouton Stop appelle onStop", () => {
    const onStop = vi.fn();
    renderUi(<Chat {...chatProps({ workingSince: FIXED_TS, onStop })} />);
    const stop = document.querySelector(".send.stop") as HTMLButtonElement;
    expect(stop).toBeTruthy();
    expect(stop.dataset.slot).toBe("button");
    expect(stop.getAttribute("aria-label")).toBe(t("action.interrupt"));
    expect(stop.querySelector("svg.lucide-square")).toBeTruthy();
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("pendant un run avec texte : la mise en file envoie mode='queue'", () => {
    const onSubmit = vi.fn();
    renderUi(<Chat {...chatProps({ workingSince: FIXED_TS, onSubmit })} />);
    fireEvent.change(ta(), { target: { value: "à traiter ensuite" } });
    const queue = document.querySelector(".follow-up-submit") as HTMLButtonElement;
    expect(queue).toBeTruthy();
    fireEvent.click(queue);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][5]).toBe("queue");
  });

  it("pendant un run : Enter met en file et Cmd+Enter fait Steer sans changer le défaut", () => {
    const onSubmit = vi.fn();
    const onFollowUpModeChange = vi.fn();
    renderUi(<Chat {...chatProps({ workingSince: FIXED_TS, onSubmit, onFollowUpModeChange })} />);

    fireEvent.change(ta(), { target: { value: "à traiter après" } });
    fireEvent.keyDown(ta(), { key: "Enter" });
    expect(onSubmit.mock.calls[0][5]).toBe("queue");
    expect(document.querySelectorAll(".follow-up-submit")).toHaveLength(0);

    fireEvent.change(ta(), { target: { value: "corrige maintenant" } });
    expect(document.querySelectorAll(".follow-up-submit")).toHaveLength(1);
    fireEvent.keyDown(ta(), { key: "Enter", metaKey: true });
    expect(onSubmit.mock.calls[1][5]).toBe("steer");
    expect(onFollowUpModeChange).not.toHaveBeenCalled();
  });

  it("respecte le choix Steer mémorisé pour Enter", () => {
    const onSubmit = vi.fn();
    renderUi(<Chat {...chatProps({ workingSince: FIXED_TS, onSubmit, followUpMode: "steer" })} />);
    fireEvent.change(ta(), { target: { value: "précision immédiate" } });
    expect(document.querySelector(".follow-up-submit.follow-up-steer")).toBeTruthy();
    fireEvent.keyDown(ta(), { key: "Enter" });
    expect(onSubmit.mock.calls[0][5]).toBe("steer");

    fireEvent.change(ta(), { target: { value: "à faire ensuite" } });
    fireEvent.keyDown(ta(), { key: "Enter", metaKey: true });
    expect(onSubmit.mock.calls[1][5]).toBe("queue");
  });

  it("n'affiche pas Steer quand le provider ne le supporte pas", () => {
    renderUi(<Chat {...chatProps({
      workingSince: FIXED_TS,
      providers: [makeProviderInfo({ capabilities: makeCapabilities({ steering: false, queue: true }) })],
    })} />);
    fireEvent.change(ta(), { target: { value: "à suivre" } });
    expect(document.querySelector(".follow-up-submit.follow-up-queue")).toBeTruthy();
    expect(document.querySelectorAll(".follow-up-submit")).toHaveLength(1);
  });
});

// Le modèle et l'effort ont chacun leur déclencheur : changer l'un ne doit
// jamais ouvrir le menu de l'autre.
describe("composer — barre hiérarchisée (plan 020)", () => {
  it("regroupe le modèle et l'effort dans un seul bouton", () => {
    renderUi(<Chat {...chatProps({ providers: [makeProviderInfo()] })} />);
    expect(document.querySelector(".model-pick .mp-model")).toBeTruthy();
    expect(document.querySelector(".effort-pick .mp-effort")).toBeTruthy();
    expect(document.querySelector(".mp-model .mp-effort-sum")).toBeTruthy();
    expect(document.querySelector(".mp-model")).toBe(document.querySelector(".mp-effort"));
  });

  it("le bouton effort ouvre seulement son popover et répond aux flèches", () => {
    renderUi(<Chat {...chatProps({ providers: [makeProviderInfo()] })} />);
    expect(document.querySelector(".ef-track")).toBeNull(); // pas dans la barre
    fireEvent.click(document.querySelector(".effort-pick .mp-effort") as HTMLButtonElement);
    const track = document.querySelector(".ef-track") as HTMLElement;
    expect(track).toBeTruthy();
    expect(document.querySelector(".model-menu")).toBeNull();
    const before = track.getAttribute("aria-valuenow");
    fireEvent.keyDown(track, { key: "ArrowRight" });
    const after = document.querySelector(".ef-track")!.getAttribute("aria-valuenow");
    expect(Number(after)).toBe(Number(before) + 1);
  });

  it("détache le cran ultracode du reste de l'échelle", () => {
    // catalogue réel de claude.rs : ultracode ferme la liste. Ce n'est pas la
    // suite du continuum (xhigh + orchestration, session seulement), donc la
    // piste s'arrête avant lui et il ne s'attrape que dans son segment.
    renderUi(<Chat {...chatProps({
      providers: [makeProviderInfo({ efforts: ["low", "medium", "high", "xhigh", "max", "ultracode"] })],
    })} />);
    fireEvent.click(document.querySelector(".effort-pick .mp-effort") as HTMLButtonElement);
    const track = document.querySelector(".ef-track") as HTMLElement;
    expect(track.classList.contains("ef-has-ultra")).toBe(true);
    // jauge segmentée : un segment par palier, ultracode détaché et éteint
    const segs = [...document.querySelectorAll(".ef-seg")] as HTMLElement[];
    expect(segs).toHaveLength(7); // Auto + les six paliers annoncés
    expect(segs[segs.length - 1].classList.contains("ef-seg-ultra")).toBe(true);
    expect(document.querySelectorAll(".ef-seg-ultra")).toHaveLength(1);
    expect(document.querySelector(".ef-seg-ultra.on")).toBeNull();

    // Fin (End n'est pas géré) : on remonte au bout à la flèche, cran par cran
    for (let i = 0; i < 6; i += 1) {
      fireEvent.keyDown(document.querySelector(".ef-track") as HTMLElement, { key: "ArrowRight" });
    }
    expect(document.querySelector(".ef-title b")?.textContent).toBe("Ultracode");
    expect(document.querySelector(".ef-seg-ultra.on.cur")).toBeTruthy();
    // ultracode ne rallume pas Max : l'échelle reste pleine, le cran courant est seul au bout
    expect(document.querySelectorAll(".ef-seg.cur")).toHaveLength(1);
  });

  it("annonce le catalogue ouvert et le referme depuis le bouton partagé", async () => {
    renderUi(<Chat {...chatProps({ providers: [makeProviderInfo()] })} />);
    const trigger = document.querySelector(".mp-model") as HTMLButtonElement;
    openModelPicker();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const controlled = document.getElementById(trigger.getAttribute("aria-controls")!);
    expect(controlled).toHaveClass("model-menu");
    fireEvent.click(trigger);
    await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "false"));
    expect(document.querySelector(".model-menu")).toBeNull();
  });

  it("le titre du modèle ouvre le catalogue et ferme le panneau effort", () => {
    renderUi(<Chat {...chatProps({ providers: [makeProviderInfo()] })} />);
    openModelPicker();
    const menu = document.querySelector(".model-menu") as HTMLElement;
    expect(menu).toBeTruthy();
    expect(menu.textContent).not.toContain("Default model");
    expect(menu.textContent).not.toContain("(default)");
    expect(within(menu).getByText("200k")).toBeTruthy();
    expect(document.querySelector(".ef-track")).toBeNull();
  });

  it("le favori modèle est un Toggle shadcn avec état pressed", () => {
    renderUi(<Chat {...chatProps({ providers: [makeProviderInfo()] })} />);
    openModelPicker();
    const favorite = screen.getAllByLabelText(t("action.add-favorite"))[0] as HTMLButtonElement;
    expect(favorite).toHaveAttribute("data-slot", "toggle");
    expect(favorite).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(favorite);
    expect(favorite).toHaveAttribute("aria-pressed", "true");
  });

  it("OpenCode rend tout le catalogue recherchable et sélectionnable dans le chat", async () => {
    const onOpenModelSettings = vi.fn();
    renderUi(<Chat {...chatProps({
      threadProvider: "opencode",
      defaults: {
        defaultProvider: "opencode",
        defaultModel: { opencode: "opencode/glm-5.2" },
        defaultEffort: { opencode: "high" },
        defaultPermissionMode: "bypassPermissions",
        favoriteModels: { opencode: ["opencode/claude-fable-5"] },
      },
      providers: [
        makeProviderInfo({
          id: "opencode", label: "OpenCode",
          models: [
            "opencode/glm-5.2",
            "opencode/claude-fable-5",
            "opencode/minimax-m3",
            "kimi-for-coding/k3",
          ],
          defaultModel: "opencode/glm-5.2",
        }),
        makeProviderInfo({ id: "claude", label: "Claude Code" }),
        makeProviderInfo({ id: "codex", label: "Codex" }),
      ],
      onOpenModelSettings,
    })} />);

    openModelPicker();
    expect(document.querySelector(".model-provider-tabs")).toBeNull();
    const list = document.querySelector(".model-menu .model-list") as HTMLElement;
    expect(within(list).queryByText("Claude Code")).toBeNull();
    expect(within(list).queryByText("Codex")).toBeNull();
    expect(within(list.querySelector(".model-options") as HTMLElement).getByText("GLM 5.2")).toBeTruthy();
    expect(within(list).getByText("Claude Fable 5")).toBeTruthy();
    expect(within(list).getByText("MiniMax M3")).toBeTruthy();
    expect(within(list).getByText("Kimi K3 · For Coding")).toBeTruthy();
    expect(list.textContent).not.toContain("Default model");
    expect(list.textContent).not.toContain("CLI default");
    expect(list.textContent).not.toContain("opencode/");

    const search = within(list).getByPlaceholderText(t("settings.model-search"));
    fireEvent.change(search, { target: { value: "kimi k3" } });
    expect(within(list).getByText("Kimi K3 · For Coding")).toBeTruthy();
    expect(within(list.querySelector(".model-options") as HTMLElement).queryByText("GLM 5.2")).toBeNull();

    fireEvent.click(within(list).getByText("Kimi K3 · For Coding"));
    await waitFor(() => expect(
      (document.querySelector(".model-pick .mp-btn") as HTMLButtonElement).textContent,
    ).toContain("Kimi K3 · For Coding"));

    openModelPicker();
    const reopenedList = document.querySelector(".model-menu .model-list") as HTMLElement;
    fireEvent.click(within(reopenedList).getByText(t("chat.manage-models")));
    expect(onOpenModelSettings).toHaveBeenCalledTimes(1);
  });

  it("menu + : le premier item est actif, flèches naviguent, Échap rend le focus", async () => {
    renderUi(<Chat {...chatProps({ providers: [makeProviderInfo()] })} />);
    const plusBtn = screen.getByTitle(t("action.add-file-image")) as HTMLButtonElement;
    fireEvent.click(plusBtn);
    const items = document.querySelectorAll('.plus-up [role="menuitem"], .plus-up [role="menuitemcheckbox"]');
    expect(items.length).toBeGreaterThan(1);
    expect(items[0]).toHaveAttribute("data-highlighted");
    fireEvent.keyDown(document.querySelector(".plus-up")!, { key: "ArrowDown" });
    await waitFor(() => expect(items[1]).toHaveAttribute("data-highlighted"));
    fireEvent.keyDown(document.querySelector(".plus-up")!, { key: "Escape" });
    await waitFor(() => expect(document.querySelector(".plus-up")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(plusBtn));
  });

  // ConsigneMenu (plan 2026-09-01) porte son propre Menu.Root ; il vit
  // maintenant en FRÈRE du Menu.Root du menu + dans .composer-tool-group
  // (ComposerControls.tsx), pas comme descendant de sa subtree — deux
  // Menu.Root imbriqués se disputeraient Échap et le clic extérieur. Ce test
  // couvre jsdom (ouverture/fermeture indépendantes) ; le focus clavier réel
  // sur deux menus flottants simultanés dans un vrai navigateur n'est PAS
  // vérifié ici.
  it("menu + et menu consigne : deux Menu.Root frères, indépendants l'un de l'autre", async () => {
    renderUi(<Chat {...chatProps({ providers: [makeProviderInfo()] })} />);
    const plusBtn = screen.getByTitle(t("action.add-file-image")) as HTMLButtonElement;
    fireEvent.click(plusBtn);
    await waitFor(() => expect(document.querySelector(".plus-up")).toBeTruthy());

    const consigneBtn = screen.getByLabelText(t("specialiste.menu-title")) as HTMLButtonElement;
    fireEvent.click(consigneBtn);
    // le titre de section répète le spécialiste en vigueur : on vise la rangée
    const aucun = () => document.querySelector(".composer-style-menu .specialiste-item .consigne-nom");
    await waitFor(() => expect(aucun()?.textContent).toBe(t("specialiste.none")));
    // ouvrir le menu consigne ne ferme pas le menu + resté ouvert au-dessus
    expect(document.querySelector(".plus-up")).toBeTruthy();

    fireEvent.click(aucun() as HTMLElement);
    await waitFor(() => expect(aucun()).toBeNull());
    // fermer (par sélection) le menu consigne ne ferme pas le menu +
    expect(document.querySelector(".plus-up")).toBeTruthy();
  });

  it("compose InputGroup, son textarea officiel et les groupes d’actions dédiés", () => {
    renderUi(<Chat {...chatProps({ workingSince: FIXED_TS })} />);
    const group = document.querySelector('.composer [data-slot="input-group"]');
    expect(group).toBeTruthy();
    expect(group).not.toHaveAttribute("data-active");
    expect(group?.querySelector('textarea[data-slot="input-group-control"]')).toBe(ta());
    expect(group?.querySelector('.ta-backdrop[data-not-typeset]')).toBeTruthy();
    expect(group?.querySelector('[data-slot="input-group-addon"][data-align="block-end"]')).toBeTruthy();
    expect(group?.querySelector('.composer-tool-group[data-slot="button-group"]')).toBeTruthy();

    ta().focus();
    expect(document.activeElement).toBe(ta());
    fireEvent.change(ta(), { target: { value: "à grouper" } });
    expect(group).not.toHaveAttribute("data-active");
    expect(group?.querySelector(".follow-up-submit")).toBeTruthy();
    expect(group?.querySelector(".composer-submit-group")).toBeNull();
  });

  it("une seule action primaire : Envoyer au repos, Stop pendant le run", () => {
    const { unmount } = renderUi(<Chat {...chatProps()} />);
    expect(document.querySelectorAll(".composer-bar .send").length).toBe(1);
    unmount();
    renderUi(<Chat {...chatProps({ workingSince: FIXED_TS })} />);
    expect(document.querySelectorAll(".composer-bar .send").length).toBe(1);
    expect(document.querySelector(".composer-bar .send.stop")).toBeTruthy();
  });

  it("goal : le menu ouvre l’éditeur, et Définir envoie `/goal …` comme s’il était tapé", () => {
    const onGoal = vi.fn();
    const onSubmit = vi.fn();
    renderUi(<Chat {...chatProps({
      onGoal,
      onSubmit,
      threadProvider: "codex",
      defaults: { defaultProvider: "codex", defaultModel: {}, defaultEffort: {}, defaultPermissionMode: "bypassPermissions" },
      providers: [makeProviderInfo({
        id: "codex", label: "Codex",
        capabilities: makeCapabilities({ goals: true }),
      })],
    })} />);
    fireEvent.click(screen.getByTitle(t("action.add-file-image")));
    fireEvent.click(screen.getByText(t("goal.menu")));
    const goalInput = document.querySelector(".goal-editor input") as HTMLInputElement;
    expect(goalInput).toBeTruthy();
    fireEvent.change(goalInput, { target: { value: "Polir le compositeur" } });
    fireEvent.click(screen.getByText(t("goal.set")));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toBe("/goal Polir le compositeur");
    expect(onSubmit.mock.calls[0][1]).toBe("codex");
    expect(onSubmit.mock.calls[0][7]).toEqual([]);
    expect(onGoal).not.toHaveBeenCalled();
    expect(document.querySelector(".goal-editor")).toBeNull();
  });

  it("goal : avec un objectif en place, le menu en déplie les détails au lieu de ne rien faire", () => {
    const goal = { kind: "goal", goal: { objective: "Polir le compositeur", status: "paused", tokensUsed: 0 }, ts: FIXED_TS } as unknown as AgentEvent;
    const props = chatProps({
      onGoal: vi.fn(),
      events: [goal],
      threadProvider: "codex",
      defaults: { defaultProvider: "codex", defaultModel: {}, defaultEffort: {}, defaultPermissionMode: "bypassPermissions" },
      providers: [makeProviderInfo({ id: "codex", label: "Codex", capabilities: makeCapabilities({ goals: true }) })],
    });
    const view = renderUi(<Chat {...props} />);
    fireEvent.click(screen.getByTitle(t("action.add-file-image")));
    fireEvent.click(screen.getByText(t("goal.menu")));
    expect(document.querySelector(".goal-bar.open")).toBeTruthy();
    expect(document.querySelector(".goal-editor")).toBeNull();
    // l'objectif retiré, aucun éditeur ne surgit à sa place
    view.rerender(<Chat {...props} events={[{ ...goal, goal: null, cleared: true } as unknown as AgentEvent]} />);
    expect(document.querySelector(".goal-bar, .goal-editor")).toBeNull();
  });

  it("contexte : l’indicateur expose un libellé et les métriques de session", async () => {
    renderUi(<Chat {...chatProps({
      usage: { context: 150_000, output: 2_500, cost: 1.25, turns: 7, window: 200_000 },
    })} />);
    const indicator = screen.getByRole("button", { name: t("chat.context-window") });
    expect(indicator).toBeTruthy();
    expect(indicator).toHaveAttribute("aria-haspopup", "dialog");
    fireEvent.click(indicator);
    const context = await screen.findByRole("heading", { name: t("chat.context-window") });
    expect(context.parentElement).toHaveTextContent("75");
    expect(context.parentElement).toHaveTextContent("7");
    expect(context.parentElement).toHaveTextContent("1.25");
  });
});

// Plan 046 : Kimi — catalogue serveur-autoritaire, thinking off/on PAR MODÈLE
// (annoncé via modelReasoning), contrôle masqué quand Kimi ne l'annonce pas.
describe("Kimi — modèles dynamiques et thinking par modèle (plan 046)", () => {
  const kimiInfo = (over: Partial<ReturnType<typeof makeProviderInfo>> = {}) =>
    makeProviderInfo({
      id: "kimi",
      label: "Kimi Code",
      models: ["kimi-for-coding", "kimi-plain"],
      defaultModel: "",
      efforts: [],
      modelReasoning: {
        // seul kimi-for-coding a le thinking confirmé par le harnais
        "kimi-for-coding": { supported_efforts: ["off", "on"], default_effort: "on" },
      },
      capabilities: makeCapabilities({
        steering: false,
        interactiveInput: true,
        imageInput: true,
        durableHistory: true,
      }),
      ...over,
    });

  it("modèle avec thinking annoncé : contrôle visible avec Auto/Off/On", () => {
    renderUi(<Chat {...chatProps({
      defaults: { defaultProvider: "kimi", defaultModel: { kimi: "kimi-for-coding" }, defaultEffort: {}, defaultPermissionMode: "default" },
      providers: [kimiInfo()],
    })} />);
    const effortButton = document.querySelector(".effort-pick .mp-effort");
    expect(effortButton).toBeTruthy();
  });

  it("modèle sans thinking annoncé : contrôle MASQUÉ (jamais de niveaux inventés)", () => {
    renderUi(<Chat {...chatProps({
      defaults: { defaultProvider: "kimi", defaultModel: { kimi: "kimi-plain" }, defaultEffort: {}, defaultPermissionMode: "default" },
      providers: [kimiInfo()],
    })} />);
    expect(document.querySelector(".effort-pick .mp-effort")).toBeNull();
  });

  it("les modèles Kimi viennent du serveur (aucune liste locale ne ressuscite)", async () => {
    renderUi(<Chat {...chatProps({
      defaults: { defaultProvider: "kimi", defaultModel: {}, defaultEffort: {}, defaultPermissionMode: "default" },
      providers: [kimiInfo({ models: ["kimi-du-serveur"] })],
    })} />);
    openModelPicker();
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByText("kimi-du-serveur")).toBeInTheDocument();
    expect(within(menu).queryByText("kimi-k3")).toBeNull();
  });
});

// Permissions à gauche, modèle à droite ; les noms longs restent tronqués.
describe("composer — grappe de méta", () => {
  it("scinde un id de modèle sur le dernier /", () => {
    expect(splitModelLabel("openrouter/z-ai-glm-5.3-flash"))
      .toEqual({ route: "openrouter/", name: "z-ai-glm-5.3-flash" });
    expect(splitModelLabel("anthropic/claude/opus-5"))
      .toEqual({ route: "anthropic/claude/", name: "opus-5" });
    expect(splitModelLabel("Sonnet 5")).toEqual({ route: "", name: "Sonnet 5" });
    expect(splitModelLabel("")).toEqual({ route: "", name: "" });
  });

  it("le sélecteur de permission reste à gauche et le modèle à droite", () => {
    renderUi(<Chat {...chatProps({ providers: [makeProviderInfo()] })} />);
    const bar = document.querySelector(".composer-bar") as HTMLElement;
    const kids = [...bar.children];
    const iSpacer = kids.findIndex((el) => el.classList.contains("flex"));
    const iSelect = kids.findIndex((el) => el.classList.contains("custom-select") || Boolean(el.querySelector(".permission-select")));
    const iModel = kids.findIndex((el) => el.classList.contains("model-pick"));
    expect(iSpacer).toBeGreaterThanOrEqual(0);
    expect(iSelect).toBeGreaterThanOrEqual(0);
    expect(iSelect).toBeLessThan(iSpacer);
    expect(iModel).toBeGreaterThan(iSpacer);
  });

  it("le libellé du modèle expose route et nom, l'id entier restant en title", () => {
    // id routé hors catalogue : le libellé EST l'id brut — c'est là que la
    // route pèse (`openrouter/z-ai-glm-5.3-flash` pliait la barre en deux).
    renderUi(<Chat {...chatProps({
      defaults: {
        defaultProvider: "antigravity",
        defaultModel: { antigravity: "openrouter/z-ai-glm-5.3-flash" },
        defaultEffort: {}, defaultPermissionMode: "bypassPermissions",
      },
      providers: [makeProviderInfo({
        id: "antigravity", label: "Antigravity",
        models: ["openrouter/z-ai-glm-5.3-flash"],
        defaultModel: "openrouter/z-ai-glm-5.3-flash",
      })],
    })} />);
    const btn = document.querySelector(".model-pick .mp-model") as HTMLButtonElement;
    expect(btn.querySelector(".mp-route")?.textContent).toBe("openrouter/");
    expect(btn.querySelector(".mp-name")?.textContent).toBe("z-ai-glm-5.3-flash");
    expect(btn.getAttribute("title")).toContain("openrouter/z-ai-glm-5.3-flash");
  });
});

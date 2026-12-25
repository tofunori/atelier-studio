// Popover d'annotation, refonte « Filet » (2026-08-28). Deux verbes vivent
// dans la rangée : ⏎ range le commentaire pour le prochain message, ⌘⏎ le pose
// à l'agent tout de suite. Ce fichier verrouille le second — c'est lui qui
// traverse le plus de couches (marque locale → fiche durable → composer).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

import Chat from "../Chat";
import { renderUi, resetTestState } from "../../test/render";
import { events } from "../../test/fixtures";
import { t } from "../../lib/i18n";
import { buildAnnotationBlock, type Mark } from "../../lib/annotations";

const PASSAGE = "Le seuil hypsométrique fixe la limite de la zone d'accumulation.";

function chatProps(over: Partial<Parameters<typeof Chat>[0]> = {}): Parameters<typeof Chat>[0] {
  return {
    events: [events.user("Explique le seuil."), events.text(PASSAGE), events.done()],
    workingSince: null, commands: [], files: [], recentFiles: [],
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

/** Sélectionne un passage rendu, comme le ferait un glissement de souris sur
 *  la réponse. Les actions de la pilule restent testables indépendamment de
 *  l’éditeur de note. */
async function selectPassage(fragment: string): Promise<void> {
  const node = [...document.querySelectorAll(".messages p, .messages li, .messages div")]
    .flatMap((el) => [...el.childNodes])
    .find((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.includes(fragment));
  if (!node) throw new Error("passage introuvable dans le rendu");

  const start = node.textContent!.indexOf(fragment);
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + fragment.length);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);

  await act(async () => {
    fireEvent.mouseUp(document.querySelector(".messages")!);
    await new Promise((r) => setTimeout(r, 0)); // le handler diffère d'un tick
  });

  await screen.findByRole("button",{name:"Annoter"});
}

/** Sélectionne un passage rendu et ouvre l’éditeur d’annotation. */
async function openEditor(fragment: string): Promise<HTMLTextAreaElement> {
  await selectPassage(fragment);
  fireEvent.click(screen.getByRole("button",{name:"Annoter"}));
  return await waitFor(() => {
    const field = document.querySelector(".atelier-chat-note textarea") as HTMLTextAreaElement | null;
    if (!field) throw new Error("éditeur d'annotation absent");
    return field;
  });
}

beforeEach(() => {
  resetTestState();
  // jsdom ne mesure rien : le handler de sélection place le popover à partir
  // du rectangle du Range, absent de l'implémentation.
  const rect = {
    x: 0, y: 0, left: 120, top: 240, right: 320, bottom: 258,
    width: 200, height: 18, toJSON: () => ({}),
  } as DOMRect;
  const proto = Range.prototype as unknown as {
    getBoundingClientRect: () => DOMRect;
    getClientRects: () => DOMRect[];
  };
  proto.getBoundingClientRect = () => rect;
  proto.getClientRects = () => [rect];
});
afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
});

describe("popover d'annotation — annoter et envoyer", () => {
  it("⏎ range le commentaire sans rien envoyer", async () => {
    const onSubmit = vi.fn();
    renderUi(<Chat {...chatProps({ onSubmit })} />);

    const field = await openEditor("seuil hypsométrique");
    fireEvent.change(field, { target: { value: "précise la référence" } });
    fireEvent.keyDown(field, { key: "Enter" });

    // le commentaire attend le prochain message : pilule dans le composer,
    // aucun tour parti
    await waitFor(() => expect(document.querySelector(".context-tiles .tile")).toBeTruthy());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("Échap garde ce qui est écrit : la note rejoint la boîte du chat, sans partir", async () => {
    const onSubmit=vi.fn();
    renderUi(<Chat {...chatProps({onSubmit})}/>);
    const field=await openEditor("seuil hypsométrique");
    fireEvent.input(field,{target:{value:"brouillon"}});
    fireEvent.keyDown(field,{key:"Escape"});
    await waitFor(()=>expect(document.querySelector(".context-tiles .tile")).toBeTruthy());
    expect(document.querySelector(".atelier-chat-note")).toBeNull();
    expect(localStorage.getItem("atelier-studio.marks.thread-A")).toContain("brouillon");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("Échap sur une boîte vide ne laisse rien", async () => {
    renderUi(<Chat {...chatProps()}/>);
    const field=await openEditor("seuil hypsométrique");
    fireEvent.keyDown(field,{key:"Escape"});
    await waitFor(()=>expect(document.querySelector(".atelier-chat-note")).toBeNull());
    expect(document.querySelector(".context-tiles .tile")).toBeNull();
  });

  it("la bulle joint la note au brouillon sans lancer de tour", async()=>{
    const onSubmit=vi.fn();renderUi(<Chat {...chatProps({onSubmit})}/>);
    const field=await openEditor("seuil hypsométrique");fireEvent.input(field,{target:{value:"précise la référence"}});
    fireEvent.click(within(screen.getByRole("dialog",{name:t("chat.annotate")})).getByRole("button",{name:"Joindre au chat"}));
    await waitFor(()=>expect(document.querySelector(".context-tiles .tile")).toBeTruthy());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(localStorage.getItem("atelier-studio.marks.thread-A")).toContain("précise la référence");
  });
  it("la saisie est la boîte commune : une ligne et des icônes, rien à supprimer tant qu'elle est neuve",async()=>{
    renderUi(<Chat {...chatProps()}/>);await openEditor("seuil hypsométrique");
    const box=within(screen.getByRole("dialog",{name:t("chat.annotate")}));
    expect(box.getAllByRole("button").map(b=>b.getAttribute("aria-label"))).toEqual(["Joindre au chat"]);
    expect(document.querySelector<HTMLButtonElement>(".atelier-chat-note .delete-note")?.hidden).toBe(true);
    expect(document.querySelector(".atelier-note-row")?.textContent).toBe("");
  });

  it("surligne directement la sélection avec la couleur choisie", async () => {
    renderUi(<Chat {...chatProps()}/>);
    await selectPassage("seuil hypsométrique");
    fireEvent.click(screen.getByRole("button", {name: "Choisir la couleur du surlignage"}));
    fireEvent.click(screen.getByRole("button", {name: "Surligner en bleu"}));
    const saved = JSON.parse(localStorage.getItem("atelier-studio.marks.thread-A") || "[]") as Mark[];
    expect(saved).toEqual([{text: "seuil hypsométrique", kind: "an", color: "blue"}]);
    expect(document.querySelector(".atelier-chat-selection")).toBeNull();
  });

});

// Une fois envoyée, l'annotation efface le surlignage du passage (saveMarks([]))
// : la bulle est la seule trace qui reste dans la conversation. Elle doit donc
// PORTER le passage, pas seulement y renvoyer.
describe("bulle d'un tour annoté", () => {
  const an = (text: string, note?: string): Mark =>
    note ? { text, kind: "an", note } : { text, kind: "an" };

  /** Rend un tour et rend la BULLE : l'aperçu de la marge porte le même
   *  texte, il ne doit pas se glisser dans les assertions. */
  function renderTurn(text: string): HTMLElement {
    renderUi(<Chat {...chatProps({ events: [events.user(text)] })} />);
    return document.querySelector(".user-bubble") as HTMLElement;
  }

  it("cite le passage au lieu de recracher le bloc destiné à l'agent", () => {
    const block = buildAnnotationBlock([an("explicite sur toute la série", "celle ci")]);
    const bubble = renderTurn(`${block}\n\nReprends la méthode.`);

    // la phrase adressée au modèle ne s'affiche plus dans la bulle
    expect(within(bubble).queryByText(/Annotations sur ma réponse/)).toBeNull();
    expect(document.querySelector(".anno-said-quote")?.textContent).toBe("explicite sur toute la série");
    expect(document.querySelector(".anno-said-note")?.textContent).toBe("celle ci");
    expect(document.querySelector(".anno-said-tail")?.textContent).toBe("Reprends la méthode.");
    // passage pris en cours de phrase : « … » aux deux bouts, en CSS seulement
    expect(document.querySelector(".anno-said-text")?.className).toBe("anno-said-text opens closes");
  });

  it("ne numérote pas (D · Fil), et marque celles qui n'ont pas de commentaire", () => {
    renderTurn(buildAnnotationBlock([an("le seuil", "trop vague"), an("La fraction glaciaire.")]));

    expect(document.querySelectorAll(".anno-said-item")).toHaveLength(2);
    expect(document.querySelector(".anno-said-idx")).toBeNull();
    // phrase complète : aucun bout ouvert
    expect(document.querySelectorAll(".anno-said-text")[1]?.className).toBe("anno-said-text");
    expect(document.querySelector(".anno-said-note.is-empty")?.textContent)
      .toBe(t("chat.annotation-mute"));
    expect(document.querySelector(".anno-said-tail")).toBeNull();
  });

  it("un message ordinaire garde son rendu de bulle", () => {
    const bubble = renderTurn("Reprends la méthode à partir du seuil.");
    expect(document.querySelector(".anno-said")).toBeNull();
    expect(bubble.textContent).toBe("Reprends la méthode à partir du seuil.");
  });
});

it("conserve l'annotation pendant un envoi provisoire et retire seulement la note confirmée",async()=>{
  const onSubmit=vi.fn();const props=chatProps({onSubmit});
  const view=renderUi(<Chat {...props}/>);
  const field=await openEditor("seuil hypsométrique");
  fireEvent.input(field,{target:{value:"À préciser"}});fireEvent.keyDown(field,{key:"Enter"});
  const composer=document.querySelector('.composer textarea') as HTMLTextAreaElement;
  fireEvent.change(composer,{target:{value:"Examine ceci"}});fireEvent.submit(composer.closest('form')!);
  await waitFor(()=>expect(onSubmit).toHaveBeenCalledTimes(1));
  const text=onSubmit.mock.calls[0][0];
  expect(localStorage.getItem('atelier-studio.marks.thread-A')).toContain('À préciser');
  view.rerender(<Chat {...props} events={[...props.events,{kind:'user',text,meta:{provisional:true,messageId:'test'}}]}/>);
  expect(localStorage.getItem('atelier-studio.marks.thread-A')).toContain('À préciser');
  view.rerender(<Chat {...props} events={[...props.events,{kind:'user',text,ts:Date.now()}]}/>);
  await waitFor(()=>expect(JSON.parse(localStorage.getItem('atelier-studio.marks.thread-A')!)).toEqual([]));
});

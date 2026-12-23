import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderUi, resetTestState } from "../../test/render";
import { setLanguage } from "../../lib/i18n";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => "/tmp/aoki-2011.pdf") }));
vi.mock("../../lib/wsBus", () => ({ wsSend: vi.fn(() => true) }));
vi.mock("../../lib/notify", () => ({ notifyArticleReady: vi.fn(async () => false) }));
vi.mock("../ui/toast", () => ({
  showError: vi.fn(),
  showInfo: vi.fn(),
  showSuccess: vi.fn(),
  showUndo: vi.fn(),
}));

import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { wsSend } from "../../lib/wsBus";
import { showUndo } from "../ui/toast";
import { openArticleDialog, resetArticleImportForTests, setAutoWrite } from "../../lib/articleImports";
import { resetIntegrationsForTests, setIntegrationsForTests } from "../../lib/integrations";
import ArticleDialog, { duplicateReason } from "./ArticleDialog";

const sent = wsSend as unknown as ReturnType<typeof vi.fn>;
const undo = showUndo as unknown as ReturnType<typeof vi.fn>;

const PREVIEW = `---
title: "Physically based snow albedo model"
year: 2011
---

## Abstract

A physically based snow albedo model has been developed.
`;

const META = {
  title: "Physically based snow albedo model",
  authors: "Aoki, T.; Kuchiki, K.",
  year: 2011,
  journal: "JGR",
  doi: "10.1029/2010JD015507",
};

function lastSent() {
  const calls = sent.mock.calls;
  return ((calls.length ? calls[calls.length - 1][0] : null) ?? {}) as Record<string, unknown>;
}

function lastRequestId() {
  const call = [...sent.mock.calls].reverse().find(([msg]) => typeof msg?.requestId === "string");
  return (call?.[0] as { requestId: string }).requestId;
}

function emit(name: string, detail: unknown) {
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

/** Ouvre le dialogue puis lance une conversion, par le vrai chemin. */
async function toConverting() {
  renderUi(<ArticleDialog />);
  openArticleDialog();
  fireEvent.click(await screen.findByText("Choisir un PDF…"));
  await screen.findByText(/En attente de la conversion/);
}

async function toReview(over: Record<string, unknown> = {}) {
  await toConverting();
  expect(lastSent().type).toBe("articleImport");
  emit("article-imported", {
    requestId: lastRequestId(),
    draftId: "a8023bcc8c7f",
    path: "/tmp/aoki-2011.pdf",
    meta: META,
    slug: "articles/aoki-2011-snow-albedo-model",
    exists: false,
    chars: 61240,
    preview: PREVIEW,
    converter: "mineru",
    duplicates: [],
    warning: null,
    ...over,
  });
  await screen.findByText("Article converti");
  await screen.findByText(String(over.slug ?? "articles/aoki-2011-snow-albedo-model"));
  sent.mockClear();
}

beforeEach(() => {
  setLanguage("fr");
  // l'import d'article écrit dans Ragdoc : configuré pour ces cas
  setIntegrationsForTests({ ragdoc: true });
  resetArticleImportForTests();
  // les cas manuels vérifient la fiche : le mode auto est éteint par défaut ici
  setAutoWrite(false);
});

afterEach(() => {
  cleanup();
  resetTestState?.();
  resetArticleImportForTests();
  vi.clearAllMocks();
});

describe("ArticleDialog", () => {
  it("reste fermé tant qu'on ne l'ouvre pas, et n'envoie rien à l'ouverture", async () => {
    renderUi(<ArticleDialog />);
    expect(screen.queryByText("Choisir un PDF…")).toBeNull();
    openArticleDialog();
    expect(await screen.findByText("Choisir un PDF…")).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
  });

  it("ignore une réponse qui n'est pas la sienne", async () => {
    await toConverting();
    emit("article-imported", { requestId: "autre-dialogue", meta: META, slug: "articles/x" });
    expect(screen.getByText(/En attente de la conversion/)).toBeTruthy();
  });

  it("remplit la fiche depuis l'import et n'écrit qu'au clic", async () => {
    await toReview();
    expect(screen.getByDisplayValue("Physically based snow albedo model")).toBeTruthy();
    expect(screen.getByDisplayValue("2011")).toBeTruthy();
    expect(screen.getByDisplayValue("10.1029/2010JD015507")).toBeTruthy();
    expect(screen.getByText("articles/aoki-2011-snow-albedo-model")).toBeTruthy();
    // l'aperçu ne garde que le corps converti, sans son en-tête
    expect(screen.getByText(/A physically based snow albedo model/)).toBeTruthy();
    expect(screen.queryByText(/year: 2011/)).toBeNull();
    expect(sent).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Ajouter à Ragdoc"));
    const msg = lastSent();
    expect(msg.type).toBe("articleWrite");
    expect(msg.draftId).toBe("a8023bcc8c7f");
    expect(msg.slug).toBe("articles/aoki-2011-snow-albedo-model");
    expect(msg.ragdoc).toBe(true);
    expect((msg.meta as { year: number }).year).toBe(2011);
  });

  it("continue la conversion en arrière-plan et ramène la fiche par le toast", async () => {
    await toConverting();
    const requestId = lastRequestId();
    fireEvent.click(screen.getByText("Continuer en arrière-plan"));
    expect(screen.queryByText(/En attente de la conversion/)).toBeNull();

    emit("article-imported", {
      requestId, draftId: "a8023bcc8c7f", path: "/tmp/aoki-2011.pdf", meta: META,
      slug: "articles/aoki-2011-snow-albedo-model", preview: PREVIEW, chars: 10, duplicates: [],
    });
    // rien ne s'ouvre de force : un toast cliquable, et la fiche au clic
    expect(screen.queryByText("Article converti")).toBeNull();
    expect(undo).toHaveBeenCalledTimes(1);
    const [message, onClick] = undo.mock.calls[0] as [string, () => void];
    expect(message).toContain("aoki-2011.pdf");
    onClick();
    expect(await screen.findByText("Article converti")).toBeTruthy();
  });

  it("consulte un doublon sans remplacer la cible d’import", async () => {
    await toReview({
      duplicates: [
        { slug: "papers/aoki-2011", snippet: "Physically based snow albedo", why: "doi" },
        { slug: "articles/aoki-snow-albedo", snippet: "snow albedo model", why: "titre" },
      ],
    });
    expect(screen.getByText(/Déjà dans le corpus/)).toBeTruthy();
    expect(screen.getByText("papers/aoki-2011")).toBeTruthy();
    expect(screen.getByText("DOI identique")).toBeTruthy();
    expect(screen.getByText("titre très proche")).toBeTruthy();

    fireEvent.click(screen.getAllByText("Consulter le document")[0]);
    expect(lastSent()).toMatchObject({type:"kbAdd",kind:"ragdoc",origin:"papers/aoki-2011"});
    fireEvent.click(screen.getByText("Ajouter à Ragdoc"));
    expect(lastSent().slug).toBe("articles/aoki-2011-snow-albedo-model");
  });

  it("dit qu'un document existe déjà, et son nom n'est pas un champ", async () => {
    await toReview({ exists: true });
    expect(screen.getByText(/existe déjà/)).toBeTruthy();
    expect(screen.queryByDisplayValue("articles/aoki-2011-snow-albedo-model")).toBeNull();
    expect(screen.getAllByRole("textbox")).toHaveLength(5);
  });

  it("transmet les métadonnées corrigées et l'option ragdoc", async () => {
    await toReview();
    fireEvent.change(screen.getByDisplayValue("Physically based snow albedo model"), {
      target: { value: "Titre corrigé" },
    });
    fireEvent.click(screen.getByText("Ajouter à Ragdoc"));
    const msg = lastSent();
    expect((msg.meta as { title: string }).title).toBe("Titre corrigé");
    expect(msg.ragdoc).toBe(true);
  });

  it("« Épingler seulement » épingle le PDF sans toucher au corpus", async () => {
    await toReview();
    fireEvent.click(screen.getByText("Épingler seulement"));
    const msg = lastSent();
    expect(msg.type).toBe("kbAdd");
    expect(msg.kind).toBe("pdf");
    expect(msg.origin).toBe("/tmp/aoki-2011.pdf");
    expect(screen.queryByText("Article converti")).toBeNull();
  });

  it("signale MinerU indisponible, et un échec d'écriture ne perd pas la fiche", async () => {
    await toReview({ converter: "local" });
    expect(screen.getByText(/MinerU indisponible/)).toBeTruthy();
    fireEvent.click(screen.getByText("Ajouter à Ragdoc"));
    emit("article-error", { requestId: lastRequestId(), message: "gbrain: disque plein" });
    // au-dessus du pied, hors de ce qui défile : l'échec ne se cherche pas
    const failure = await screen.findByRole("alert");
    expect(failure).toHaveTextContent("gbrain: disque plein");
    expect(failure.closest(".ui-window-body")).toBeNull();
    expect(screen.getByText("articles/aoki-2011-snow-albedo-model")).toBeTruthy();
    expect(screen.getByText("Ajouter à Ragdoc")).toBeTruthy();
  });

  it("ferme la fiche après écriture", async () => {
    await toReview();
    fireEvent.click(screen.getByText("Ajouter à Ragdoc"));
    emit("article-written", {
      requestId: lastRequestId(), slug: "articles/x", updated: true, ragdoc: { ok: true },
    });
    // la fiche est retirée (le conteneur de dialogue peut survivre le temps de
    // son animation de fermeture — c'est son contenu qui fait foi)
    await waitFor(() => {
      expect(screen.queryByText("articles/aoki-2011-snow-albedo-model")).toBeNull();
    });
    expect(screen.queryByText("Ajouter à Ragdoc")).toBeNull();
  });

  it("un import abandonné ne réveille plus le dialogue", async () => {
    await toConverting();
    const stale = lastRequestId();
    fireEvent.click(screen.getByText("Abandonner"));
    expect(screen.queryByText(/En attente de la conversion/)).toBeNull();
    emit("article-imported", { requestId: stale, meta: META, slug: "articles/x", preview: PREVIEW });
    expect(screen.queryByText("Article converti")).toBeNull();
    expect(undo).not.toHaveBeenCalled();
  });
});

describe("mode automatique", () => {
  it("écrit automatiquement sous sa propre identité sans écraser le doublon DOI", async () => {
    setAutoWrite(true);
    await toConverting();
    emit("article-imported", {
      requestId: lastRequestId(), draftId: "a8023bcc8c7f", path: "/tmp/aoki-2011.pdf",
      meta: META, slug: "articles/aoki-2011-snow-albedo-model", preview: PREVIEW,
      chars: 61240, converter: "mineru", metaSource: "crossref",
      duplicates: [
        { slug: "articles/aoki-snow", why: "titre" },
        { slug: "papers/aoki-2011", why: "doi" },
      ],
    });
    const msg = lastSent();
    expect(msg.type).toBe("articleWrite");
    // le DOI identique désigne LA page à mettre à jour ; le titre proche, non
    expect(msg.slug).toBe("articles/aoki-2011-snow-albedo-model");
    expect(msg.draftId).toBe("a8023bcc8c7f");
    expect(await screen.findByText(/Indexation et vérification dans Ragdoc/)).toBeTruthy();

    emit("article-written", { requestId: msg.requestId, slug: "papers/aoki-2011", updated: true });
    await waitFor(() => expect(screen.queryByText(/Indexation et vérification dans Ragdoc/)).toBeNull());
    expect(undo).toHaveBeenCalled();
    expect((undo.mock.calls[0] as [string])[0]).toContain("papers/aoki-2011");
  });

  it("montre la page écrite au lieu d'un dialogue vide", async () => {
    setAutoWrite(true);
    await toConverting();
    emit("article-imported", {
      requestId: lastRequestId(), draftId: "a8023bcc8c7f", path: "/tmp/aoki-2011.pdf",
      meta: META, slug: "articles/aoki-2011-snow-albedo-model", preview: PREVIEW,
      chars: 61240, converter: "mineru", metaSource: "crossref", duplicates: [],
    });
    const writeId = lastSent().requestId;
    emit("article-written", {
      requestId: writeId, slug: "articles/aoki-2011-snow-albedo-model", updated: false,
    });
    // PIÈGE (vécu 2026-08-26) : la phase « done » n'avait aucune vue — rouvrir
    // l'import depuis le rail donnait un dialogue avec un titre et rien d'autre.
    expect(await screen.findByText(/articles\/aoki-2011-snow-albedo-model/)).toBeTruthy();
    expect(screen.getByText("Ouvrir la page")).toBeTruthy();
  });

  it("prévient quand les métadonnées ont été devinées", async () => {
    setAutoWrite(true);
    await toConverting();
    emit("article-imported", {
      requestId: lastRequestId(), draftId: "a8023bcc8c7f", path: "/tmp/aoki-2011.pdf",
      meta: META, slug: "articles/x", preview: PREVIEW, metaSource: "texte", duplicates: [],
    });
    emit("article-written", { requestId: lastSent().requestId, slug: "articles/x", updated: false });
    await waitFor(() => expect(undo).toHaveBeenCalled());
    expect((undo.mock.calls[0] as [string])[0]).toContain("déduites");
  });

  it("rend la main sur la fiche quand l'écriture échoue", async () => {
    setAutoWrite(true);
    await toConverting();
    emit("article-imported", {
      requestId: lastRequestId(), draftId: "a8023bcc8c7f", path: "/tmp/aoki-2011.pdf",
      meta: META, slug: "articles/x", preview: PREVIEW, duplicates: [],
    });
    emit("article-error", { requestId: lastSent().requestId, message: "gbrain: disque plein" });
    expect(await screen.findByText("Article converti")).toBeTruthy();
    expect(screen.getByText("gbrain: disque plein")).toBeTruthy();
  });

  it("laisse la fiche en attente quand le mode est désactivé", async () => {
    setAutoWrite(false);
    await toReview();
    expect(sent).not.toHaveBeenCalled();
    expect(screen.getByText("Ajouter à Ragdoc")).toBeTruthy();
  });
});

describe("la suite du texte", () => {
  it("la demande une fois, et la met à la suite", async () => {
    await toReview();
    // le début est là d'abord, et la longueur du tout
    expect(screen.getByText(/A physically based snow albedo model/)).toBeTruthy();
    expect(screen.getByText("61 240 caractères")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Afficher la suite" }));
    const msg = lastSent();
    expect(msg.type).toBe("articleDraft");
    expect(msg.draftId).toBe("a8023bcc8c7f");

    emit("article-draft-text", {
      draftId: "a8023bcc8c7f",
      chars: 61240,
      markdown: "## Abstract\n\nTexte intégral de l'article, section par section.",
    });
    expect(await screen.findByText(/Texte intégral de l'article/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Afficher la suite" })).toBeNull();
  });

  it("n'offre pas de suite à un texte déjà entier", async () => {
    await toReview({ chars: PREVIEW.length });
    expect(screen.queryByRole("button", { name: "Afficher la suite" })).toBeNull();
  });

  it("un brouillon disparu se dit, et la fiche reste", async () => {
    await toReview();
    const more = screen.getByRole("button", { name: "Afficher la suite" });
    fireEvent.click(more);
    expect(more).toHaveAttribute("aria-busy", "true");
    emit("article-error", { requestId: lastRequestId(), message: "brouillon introuvable" });
    expect(await screen.findByRole("alert")).toHaveTextContent("brouillon introuvable");
    expect(more).not.toHaveAttribute("aria-busy");
    expect(screen.getByText("Ajouter à Ragdoc")).toBeTruthy();
  });
});

describe("plusieurs imports à la fois", () => {
  it("accepte un second PDF pendant la conversion du premier", async () => {
    await toConverting();
    const first = lastRequestId();
    (openDialog as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce("/tmp/box-2001.pdf");
    fireEvent.click(screen.getByText("Ajouter un autre PDF"));
    // l'onglet du second ET son en-tête portent son nom
    expect((await screen.findAllByText("box-2001.pdf")).length).toBeGreaterThan(1);
    const second = lastRequestId();
    expect(second).not.toBe(first);
    // le premier reste atteignable dans la barre d'onglets
    expect(screen.getByText("aoki-2011.pdf")).toBeTruthy();
    expect(lastSent().path).toBe("/tmp/box-2001.pdf");
  });

  it("un échec ne bloque rien : on écarte, on réessaie, ou on en dépose un autre", async () => {
    await toConverting();
    const requestId = lastRequestId();
    emit("article-error", { requestId, message: "MinerU a échoué (quota)" });
    await screen.findByText("MinerU a échoué (quota)");
    expect(screen.getByText("Ajouter un autre PDF")).toBeTruthy();

    fireEvent.click(screen.getByText("Réessayer"));
    await screen.findByText(/En attente de la conversion/);
    expect(lastSent().path).toBe("/tmp/aoki-2011.pdf");
    expect(lastRequestId()).not.toBe(requestId);
  });

  it("ne remplace pas la fiche affichée quand un autre import se termine", async () => {
    await toReview();
    (openDialog as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce("/tmp/box-2001.pdf");
    fireEvent.click(screen.getByText("Ajouter un autre PDF"));
    await screen.findByText(/En attente de la conversion/);
    const second = lastRequestId();
    // on revient sur la première fiche, puis le second arrive
    fireEvent.click(screen.getByText("aoki-2011.pdf"));
    await screen.findByText("Article converti");
    emit("article-imported", {
      requestId: second, draftId: "bbbbbbbbbbbb", path: "/tmp/box-2001.pdf",
      meta: { title: "Sublimation" }, slug: "articles/box-2001", preview: PREVIEW, duplicates: [],
    });
    // la fiche sous les doigts ne bouge pas ; un toast propose l'autre
    expect(screen.getByText("articles/aoki-2011-snow-albedo-model")).toBeTruthy();
    expect(undo).toHaveBeenCalledTimes(1);
  });
});

describe("duplicateReason", () => {
  it("nomme la raison du doublon", () => {
    expect(duplicateReason("doi")).toBe("DOI identique");
    expect(duplicateReason("titre")).toBe("titre très proche");
    expect(duplicateReason(undefined)).toBe("titre très proche");
  });
});

describe("Ragdoc non configuré", () => {
  it("le dialogue ne s'ouvre pas et rien ne part", async () => {
    resetIntegrationsForTests();
    renderUi(<ArticleDialog />);
    openArticleDialog();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(wsSend).not.toHaveBeenCalled();
  });
});

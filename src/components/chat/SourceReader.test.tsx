// Lecteur d'une page du dépôt : ce qu'il demande, ce qu'il montre, et surtout
// ce qu'il n'écrit pas.
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import SourceReader from "./SourceReader";
import { renderUi, resetTestState } from "../../test/render";
import { setLanguage } from "../../lib/i18n";
import { resetIntegrationsForTests, setIntegrationsForTests } from "../../lib/integrations";

const envoyes: unknown[] = [];
vi.mock("../../lib/wsBus", () => ({
  wsSend: (msg: unknown) => { envoyes.push(msg); return true; },
}));

const PAGE = `---
type: article
title: >-
  Narrowband-to-broadband albedo conversion for glacier ice and snow: equations
  based on modeling and ranges of validity of the equations
year: 2003
doi: 10.1016/j.rse.2003.10.010
origin: >-
  /Users/tofunori/Downloads/Articles_scientifiques/1-s2.0-S003442570300275X-main.pdf
authors:
  - 'Wouter Greuell, Johannes Oerlemans'
converter: mineru
---

## 1. Introduction

The surface albedo is the fraction of the incident solar radiative flux.

<table><tr><td>Study</td><td>RCP2.6</td></tr><tr><td>This study</td><td>90±36</td></tr></table>
`;

function repond(slug: string, extra: Record<string, unknown> = {}) {
  act(() => {
    window.dispatchEvent(new CustomEvent("gbrain-page", {
      detail: { slug, markdown: PAGE, chars: PAGE.length, ...extra },
    }));
  });
}

beforeEach(() => {
  resetTestState(); setLanguage("fr"); envoyes.length = 0;
  // pages du dépôt : Ragdoc et gbrain configurés (Réglages → Intégrations)
  setIntegrationsForTests({ ragdoc: true, gbrain: "ssh" });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); resetIntegrationsForTests(); });

describe("SourceReader — page du dépôt", () => {
  const SLUG = "articles/greuell-2003-narrowband-broadband-albedo-conversion";
  const props = () => ({
    target: { kind: "gbrain" as const, slug: SLUG },
    backLabel: "Retour à Ragdoc",
    onClose: vi.fn(),
    onPin: vi.fn(),
  });

  it("demande la page au montage, sans rien écrire dans la base", () => {
    renderUi(<SourceReader {...props()} />);
    expect(envoyes).toEqual([{ type: "kbGbrainPage", slug: SLUG }]);
    // aucun kbAdd : lire n'épingle pas
    expect(envoyes.some((m) => (m as { type: string }).type === "kbAdd")).toBe(false);
  });

  it("gbrain non configuré : rien n'est demandé, une ligne vers les réglages", () => {
    setIntegrationsForTests({ ragdoc: true, gbrain: null });
    renderUi(<SourceReader {...props()} />);
    expect(envoyes).toEqual([]);
    expect(screen.getByRole("status").textContent).toMatch(/gbrain n’est pas configuré/);
  });

  it("Ragdoc non configuré : une page Ragdoc n'est pas demandée non plus", () => {
    setIntegrationsForTests({ ragdoc: false, gbrain: "ssh" });
    renderUi(<SourceReader target={{ kind: "ragdoc", slug: "a" }} backLabel="Retour" onClose={vi.fn()} />);
    expect(envoyes).toEqual([]);
    expect(screen.getByRole("status").textContent).toMatch(/Ragdoc n’est pas configuré/);
  });

  it("transforme le front matter en fiche au lieu de l'afficher en YAML", () => {
    const p = props();
    renderUi(<SourceReader {...p} />);
    repond(SLUG);
    expect(screen.getByRole("heading", { name: /Narrowband-to-broadband albedo conversion/ })).toBeTruthy();
    expect(screen.getByText("Wouter Greuell, Johannes Oerlemans")).toBeTruthy();
    expect(screen.getByText("2003 · 10.1016/j.rse.2003.10.010 · converti par mineru")).toBeTruthy();
    // le pied dit d'où vient le texte : le fichier et son dossier, pas tout le chemin
    expect(screen.getByText("Articles_scientifiques/1-s2.0-S003442570300275X-main.pdf")).toBeTruthy();
    // le corps ne commence pas par de la plomberie
    expect(screen.queryByText(/^type: article/)).toBeNull();
  });

  it("rend le tableau HTML de MinerU comme un vrai tableau", () => {
    const p = props();
    const { container } = renderUi(<SourceReader {...p} />);
    repond(SLUG);
    const table = container.querySelector(".article-text table");
    expect(table).toBeTruthy();
    expect(table?.textContent).toContain("90±36");
    // et surtout : pas de balises à l'écran
    expect(container.textContent).not.toContain("<td>");
  });

  it("bascule vers la source, qui montre le markdown brut", () => {
    const p = props();
    const { container } = renderUi(<SourceReader {...p} />);
    repond(SLUG);
    fireEvent.click(screen.getByRole("radio", { name: "Source Markdown" }));
    const src = container.querySelector(".article-source");
    expect(src?.textContent).toContain("type: article");
    expect(src?.textContent).toContain("<table>");
    expect(container.querySelector(".article-text")).toBeNull();
  });

  it("ignore une réponse qui concerne une autre page", () => {
    const p = props();
    renderUi(<SourceReader {...p} />);
    repond("articles/quelqu-un-d-autre");
    expect(screen.getByText("Lecture du document…")).toBeTruthy();
  });

  it("dit l'échec au lieu de rester sur un écran vide", () => {
    const p = props();
    renderUi(<SourceReader {...p} />);
    act(() => {
      window.dispatchEvent(new CustomEvent("gbrain-page", {
        detail: { slug: SLUG, markdown: "", error: "Page gbrain introuvable" },
      }));
    });
    expect(screen.getByText("Page gbrain introuvable")).toBeTruthy();
    // et propose de redemander la même page
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(envoyes).toEqual([{ type: "kbGbrainPage", slug: SLUG }, { type: "kbGbrainPage", slug: SLUG }]);
    expect(screen.getByText("Lecture du document…")).toBeTruthy();
  });

  it("épingle et revient d'où l'on vient, sur demande explicite", () => {
    const p = props();
    renderUi(<SourceReader {...p} />);
    repond(SLUG);
    fireEvent.click(screen.getByRole("button", { name: "Épingler dans la base" }));
    expect(p.onPin).toHaveBeenCalledWith(SLUG);
    fireEvent.click(screen.getByRole("button", { name: "Retour à Ragdoc" }));
    expect(p.onClose).toHaveBeenCalledTimes(1);
  });
});

describe("SourceReader — highlightQuote (tâche 6)", () => {
  const SLUG = "s";

  it("highlightQuote surligne la première occurrence du texte rendu (repli mark, jsdom sans Custom Highlight API)", async () => {
    renderUi(<SourceReader target={{ kind: "gbrain", slug: SLUG }} backLabel="Retour" onClose={() => {}} highlightQuote="aerosol deposition" />);
    repond(SLUG, { markdown: "Le fire aerosol deposition réduit l'albédo." });
    await waitFor(() => {
      expect((window as any).CSS?.highlights?.has?.("reader-quote") || document.querySelector(".reader-quote")).toBeTruthy();
    });
    const mark = document.querySelector(".reader-quote");
    expect(mark?.textContent?.toLowerCase()).toContain("aerosol deposition");
  });

  it("citation introuvable dans le texte rendu : ne casse rien, aucun mark", async () => {
    renderUi(<SourceReader target={{ kind: "gbrain", slug: SLUG }} backLabel="Retour" onClose={() => {}} highlightQuote="texte totalement absent du corps" />);
    repond(SLUG, { markdown: "Le fire aerosol deposition réduit l'albédo." });
    await screen.findByText(/fire aerosol deposition/);
    expect(document.querySelector(".reader-quote")).toBeNull();
  });

  it("citation robuste à un accent manquant (normalisation NFKD)", async () => {
    renderUi(<SourceReader target={{ kind: "gbrain", slug: SLUG }} backLabel="Retour" onClose={() => {}} highlightQuote="EPAISSEUR de 500 m" />);
    repond(SLUG, { markdown: "Une épaisseur de 500 m a été mesurée." });
    await waitFor(() => expect(document.querySelector(".reader-quote")).toBeTruthy());
  });

  it("sans highlightQuote : aucun mark posé", async () => {
    renderUi(<SourceReader target={{ kind: "gbrain", slug: SLUG }} backLabel="Retour" onClose={() => {}} />);
    repond(SLUG, { markdown: "Le fire aerosol deposition réduit l'albédo." });
    await screen.findByText(/fire aerosol deposition/);
    expect(document.querySelector(".reader-quote")).toBeNull();
  });
});

describe("SourceReader — source de la base", () => {
  const ID = "cc54233a";
  const props = (over = {}) => ({
    target: { kind: "source" as const, id: ID },
    backLabel: "Retour à la base",
    onClose: vi.fn(),
    onToggleFull: vi.fn(),
    full: false,
    ...over,
  });

  const CSV = `lexique_syntaxe.csv — 1188 lignes × 5 colonnes (séparateur : virgule)

## Colonnes

| colonne | type | remplissage | étendue / valeurs |
| --- | --- | --- | --- |
| frequence | nombre | complète | 1 → 9 (moy. 1.399) |
`;

  function repondSource(detail: Record<string, unknown>) {
    act(() => {
      window.dispatchEvent(new CustomEvent("source-text", { detail: { id: ID, ...detail } }));
    });
  }

  it("demande le texte stocké, pas le fichier — et n'attache rien", () => {
    renderUi(<SourceReader {...props()} />);
    expect(envoyes).toEqual([{ type: "kbSourceText", id: ID }]);
    expect(envoyes.some((m) => (m as { type: string }).type === "kbAdd")).toBe(false);
  });

  it("montre le profil du CSV — ce qui entre vraiment dans le contexte", () => {
    const { container } = renderUi(<SourceReader {...props()} />);
    repondSource({ kind: "file", title: "lexique_syntaxe.csv", chars: 2223, text: CSV });
    expect(screen.getByText("lexique_syntaxe.csv")).toBeTruthy();
    // le compte est dit en clair : 68 ko sur disque, 2 223 car. ici
    expect(screen.getByText("2 223 car. en contexte")).toBeTruthy();
    expect(container.querySelector(".article-text table")?.textContent).toContain("1 → 9");
  });

  it("un dossier se parcourt par ses fichiers, pas en bloc collé", () => {
    const { container } = renderUi(<SourceReader {...props()} />);
    repondSource({
      kind: "folder", title: "manuscript_ch1", chars: 103094,
      files: [{ rel: "CEE_RULES.md", chars: 13290 }, { rel: "discussion_en.tex", chars: 1730 }],
    });
    expect(container.querySelectorAll(".kbr-file").length).toBe(2);
    expect(screen.getByText("CEE_RULES.md")).toBeTruthy();
    expect(screen.getByText("13 290 car.")).toBeTruthy();
    expect(screen.getByText("2 fichiers")).toBeTruthy();
    // rien à basculer ni à chercher : un dossier n'a pas de « source » à montrer
    expect(screen.queryByRole("radio", { name: "Source Markdown" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Chercher dans le texte" })).toBeNull();
  });

  it("règle le texte intégral depuis la lecture", () => {
    const p = props();
    renderUi(<SourceReader {...p} />);
    repondSource({ kind: "file", title: "lexique_syntaxe.csv", chars: 2223, text: CSV });
    fireEvent.click(screen.getByRole("button", { name: "Texte intégral", pressed: false }));
    expect(p.onToggleFull).toHaveBeenCalledWith(ID);
  });

  it("ignore la réponse d'une autre source", () => {
    renderUi(<SourceReader {...props()} />);
    act(() => {
      window.dispatchEvent(new CustomEvent("source-text", {
        detail: { id: "quelqu-un-d-autre", text: "pas moi" },
      }));
    });
    expect(screen.getByText("Lecture du document…")).toBeTruthy();
  });
});

describe("SourceReader — long reading", () => {
  it("searches across inline markup and exposes the section plan", () => {
    renderUi(<SourceReader target={{ kind: "gbrain", slug: "long" }} backLabel="Retour" onClose={() => {}} />);
    repond("long", {markdown:"## Methods\n\nSurface **albedo** decreases.\n\n## Results\n\nSurface albedo decreases again."});
    fireEvent.click(screen.getByRole("button", {name:"Chercher dans le texte"}));
    fireEvent.change(screen.getByRole("searchbox", {name:"Chercher dans le texte"}), {target:{value:"surface albedo decreases"}});
    expect(screen.getByRole("status").textContent).toBe("1/2");
    fireEvent.click(screen.getByRole("button", {name:"Résultat suivant"}));
    expect(screen.getByRole("status").textContent).toBe("2/2");
    fireEvent.click(screen.getByRole("button", {name:"Plan"}));
    expect(screen.getByRole("navigation", {name:"Plan de l’article"})).toBeTruthy();
  });
  it("restores the scroll position when reopening a source", () => {
    const props = { target: { kind: "gbrain" as const, slug: "resume" }, backLabel: "Retour", onClose: () => {} };
    const first = renderUi(<SourceReader {...props} />); repond("resume");
    const scroller = first.container.querySelector(".kbr-scroll") as HTMLElement; scroller.scrollTop = 540;
    first.unmount();
    const second = renderUi(<SourceReader {...props} />); repond("resume");
    expect((second.container.querySelector(".kbr-scroll") as HTMLElement).scrollTop).toBe(540);
  });
});

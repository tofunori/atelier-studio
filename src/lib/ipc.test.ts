import { describe, expect, it } from "vitest";
import { isTrustedAtelierMessage, withAtelierToken } from "./ipc";

// isTrustedAtelierMessage garde le postMessage galerie→app : origine loopback
// dans la plage de ports atelier, nonce exact, payload borné aux clés connues.
function msg(origin: string, data: unknown): MessageEvent<unknown> {
  return { origin, data } as MessageEvent<unknown>;
}

describe("isTrustedAtelierMessage", () => {
  const nonce = "nonce-123";

  it("accepte un theme-request loopback avec le bon nonce", () => {
    const e = msg("http://127.0.0.1:18790", { type: "atelier-theme-request", nonce });
    expect(isTrustedAtelierMessage(e, nonce)).toBe(true);
  });

  it("refuse un nonce inconnu", () => {
    const e = msg("http://127.0.0.1:18790", { type: "atelier-theme-request", nonce: "autre" });
    expect(isTrustedAtelierMessage(e, nonce)).toBe(false);
  });

  it("refuse une origine hors loopback ou hors plage de ports", () => {
    const payload = { type: "atelier-theme-request", nonce };
    expect(isTrustedAtelierMessage(msg("https://evil.example", payload), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg("http://localhost:18790", payload), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:80", payload), nonce)).toBe(false);
  });

  it("refuse un payload avec des clés inattendues", () => {
    const e = msg("http://127.0.0.1:18790", { type: "atelier-theme-request", nonce, extra: 1 });
    expect(isTrustedAtelierMessage(e, nonce)).toBe(false);
  });

  it("revue un par un : un commentaire du relecteur, ou la fin, et rien d'autre", () => {
    const origin = "http://127.0.0.1:18790";
    const review = { doc: "/p/main.tex", mode: "open", path: "/p/s.tex", id: "rv1-2", n: 2, total: 5,
      author: "Christophe Kinnard", comment: "Quel angle ?", quote: "solar zenith angle", now: "solar zenith angle", line: 4 };
    expect(isTrustedAtelierMessage(msg(origin, { type: "atelier-review-comment", nonce, text: "Commentaire 2 sur 5", review }), nonce)).toBe(true);
    expect(isTrustedAtelierMessage(msg(origin, { type: "atelier-review-comment", nonce, text: "",
      review: { doc: "/p/main.tex", mode: "likely", done: true } }), nonce)).toBe(true);
    expect(isTrustedAtelierMessage(msg(origin, { type: "atelier-review-comment", nonce, text: "x",
      review: { ...review, n: -1 } }), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg(origin, { type: "atelier-review-comment", nonce, text: "x",
      review: { ...review, mode: "all" } }), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg(origin, { type: "atelier-review-comment", nonce, text: "x",
      review: { ...review, extra: true } }), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg(origin, { type: "atelier-review-comment", nonce, text: "x",
      review: { doc: "/p/main.tex", mode: "open", done: false } }), nonce)).toBe(false);
    // ses retouches : sa phrase avant/après, si elle s'applique, ou l'échec d'un geste
    expect(isTrustedAtelierMessage(msg(origin, { type: "atelier-review-comment", nonce, text: "Modification 1 sur 64",
      review: { ...review, mode: "edit", kind: "edit", edit: "apply", ready: true } }), nonce)).toBe(true);
    expect(isTrustedAtelierMessage(msg(origin, { type: "atelier-review-comment", nonce, text: "",
      review: { doc: "/p/main.tex", mode: "edit", error: "Le passage a changé depuis." } }), nonce)).toBe(true);
    expect(isTrustedAtelierMessage(msg(origin, { type: "atelier-review-comment", nonce, text: "x",
      review: { ...review, mode: "edit", ready: "oui" } }), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg(origin, { type: "atelier-review-comment", nonce, text: "",
      review: { doc: "/p/main.tex", mode: "edit", error: "x", done: true } }), nonce)).toBe(false);
  });

  it("accepte atelier-open-tab avec url bornée et refuse sans url", () => {
    const ok = msg("http://127.0.0.1:19789", { type: "atelier-open-tab", nonce, url: "/fichier.pdf" });
    const ko = msg("http://127.0.0.1:19789", { type: "atelier-open-tab", nonce });
    expect(isTrustedAtelierMessage(ok, nonce)).toBe(true);
    expect(isTrustedAtelierMessage(ko, nonce)).toBe(false);
  });

  it("accepte atelier-open-pdf avec tex+pdf et refuse un chemin manquant", () => {
    const ok = msg("http://127.0.0.1:19789", {
      type: "atelier-open-pdf", nonce,
      tex: "/projet/doc.tex", pdf: "/projet/doc.pdf", title: "doc.tex — PDF",
    });
    const ko = msg("http://127.0.0.1:19789", { type: "atelier-open-pdf", nonce, tex: "/projet/doc.tex" });
    expect(isTrustedAtelierMessage(ok, nonce)).toBe(true);
    expect(isTrustedAtelierMessage(ko, nonce)).toBe(false);
  });

  it("accepte une pièce jointe galerie structurée avec aperçu", () => {
    const e = msg("http://127.0.0.1:19000", {
      type: "atelier-add-to-chat",
      nonce,
      text: "/projet/plot.png\nLis ce fichier.",
      path: "/projet/plot.png",
      name: "plot.png",
      previewUrl: "http://127.0.0.1:19000/plot.png",
      requestId: "add-plot-1",
    });
    expect(isTrustedAtelierMessage(e, nonce)).toBe(true);
  });

  it("accepte la figure d'un Word avec son image, et rien d'autre qu'une image", () => {
    const figure = (image: unknown, note?: unknown) => isTrustedAtelierMessage(msg("http://127.0.0.1:19000", {
      type: "atelier-add-to-chat", nonce, text: "/projet/these.docx (p206) : figure", path: "/projet/these.docx", name: "Figure 2.4", image, ...(note === undefined ? {} : { note }),
    }), nonce);
    expect(figure("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
    expect(figure("data:image/png;base64,iVBORw0KGgo=", "Agrandis la légende")).toBe(true);
    expect(figure("data:image/png;base64,iVBORw0KGgo=", 3)).toBe(false);
    for (const image of ["http://127.0.0.1:19000/docx/media", "data:text/html;base64,PGI+", "data:image/svg+xml;base64,PHN2Zz4=", 3]) {
      expect(figure(image), String(image)).toBe(false);
    }
  });

  it("valide le choix explicite brouillon ou envoi direct", () => {
    for (const direct of [true, false]) expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", {
      type: "atelier-add-to-chat", nonce, text: "Figure", direct,
    }), nonce)).toBe(true);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", {
      type: "atelier-add-to-chat", nonce, text: "Figure", direct: "true",
    }), nonce)).toBe(false);
  });

  it("accepte « Joindre le PDF au chat » avec un chemin et refuse une clé en trop", () => {
    const ok = { type: "atelier-attach-pdf", nonce, rel: "zotero/ABCD1234/Warren 1982.pdf" };
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", ok), nonce)).toBe(true);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...ok, requestId: "pdf-1" }), nonce)).toBe(true);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...ok, requestId: 42 }), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...ok, rel: "" }), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...ok, direct: true }), nonce)).toBe(false);
  });

  it("accepte « Ouvrir le chat » de la recette et rien d'autre", () => {
    const ok = { type: "atelier-open-thread", nonce, threadId: "th-42" };
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", ok), nonce)).toBe(true);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...ok, threadId: "" }), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...ok, send: true }), nonce)).toBe(false);
  });

  it("ouvre le lien d'un document : une adresse complète du web ou un courriel, rien d'autre", () => {
    const from = (url: unknown, more = {}) => isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { type: "atelier-open-url", nonce, url, ...more }), nonce);
    for (const url of ["https://doi.org/10.1038/s41586-021-03436-z", "http://exemple.ca", "mailto:marie.roy@exemple.ca"]) expect(from(url)).toBe(true);
    for (const url of ["", "exemple.ca", "/.fig_thumbs/latex_studio.html", "//exemple.ca", "https://", "https:exemple.ca", "file:///etc/passwd", "javascript:alert(1)", "atelier://reglages", 42, undefined]) expect(from(url)).toBe(false);
    expect(from(`https://exemple.ca/${"a".repeat(5000)}`)).toBe(false);
    expect(from("https://exemple.ca", { title: "Relevé" })).toBe(false);
  });

  it("ouvre, cite ou montre un article par sa clé Zotero, et rien d'autre", () => {
    const from = (data: Record<string, unknown>) => isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { type: "atelier-zotero-item", nonce, ...data }), nonce);
    for (const action of ["open", "cite", "reveal"]) for (const ref of ["HL2WD76H", "5550001/HL2WD76H"]) expect(from({ action, ref })).toBe(true);
    for (const ref of ["", "HL2", "hl2wd76h", "../HL2WD76H", "groupe/HL2WD76H", 42, undefined]) expect(from({ action: "open", ref })).toBe(false);
    expect(from({ action: "delete", ref: "HL2WD76H" })).toBe(false);
    expect(from({ action: "cite", ref: "HL2WD76H", path: "/a.tex" })).toBe(false);
    expect(from({ action: "open", ref: "PDFA1234", annot: "1766840000000-3" })).toBe(true);
    for (const annot of ["", 3, "a".repeat(5000)]) expect(from({ action: "open", ref: "PDFA1234", annot })).toBe(false);
    expect(from({ action: "cite", ref: "PDFA1234", annot: "1766840000000-3" })).toBe(false);
    // depuis un Word : la phrase qui cite l'article, quatre textes et rien d'autre
    const cited = { cite: "Roy, 2020", claim: "Le névé fond (Roy, 2020).", before: "", page: "" };
    expect(from({ action: "open", ref: "HL2WD76H", cited })).toBe(true);
    for (const wrong of [{ ...cited, claim: 3 }, { ...cited, path: "/a.docx" }, { cite: "Roy, 2020" }, { ...cited, claim: "a".repeat(5000) }, "Roy, 2020", null]) {
      expect(from({ action: "open", ref: "HL2WD76H", cited: wrong })).toBe(false);
    }
    expect(from({ action: "cite", ref: "HL2WD76H", cited })).toBe(false);
  });

  it("accepte le « Coller » du panneau Word, sans rien de plus", () => {
    const ok = { type: "atelier-paste", nonce };
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", ok), nonce)).toBe(true);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...ok, text: "x" }), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg("https://exemple.ca", ok), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...ok, nonce: "autre" }), nonce)).toBe(false);
  });

  it("accepte un mot à corriger dans son texte, et un mot seul pour le dictionnaire", () => {
    const from = (data: Record<string, unknown>) => isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { nonce, ...data }), nonce);
    const ask = { type: "atelier-spelling", id: 3, text: "La glasse fond", start: 3, end: 9 };
    expect(from(ask)).toBe(true);
    expect(from({ ...ask, end: 15 })).toBe(false);
    expect(from({ ...ask, start: 9 })).toBe(false);
    expect(from({ ...ask, start: -1 })).toBe(false);
    expect(from({ ...ask, path: "/a" })).toBe(false);
    const learn = { type: "atelier-spelling-learn", word: "névé" };
    expect(from(learn)).toBe(true);
    expect(from({ ...learn, word: "" })).toBe(false);
    expect(from({ ...learn, word: "deux mots" })).toBe(false);
    expect(from({ ...learn, word: "a".repeat(101) })).toBe(false);
  });

  it("accepte l'ouverture d'un fichier du manuscrit à une ligne et une colonne, bornées", () => {
    const ok = { type: "atelier-open-file", nonce, path: "/Users/t/these/sections/discussion.tex", line: 18 };
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", ok), nonce)).toBe(true);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...ok, line: undefined }), nonce)).toBe(true);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...ok, ch: 34 }), nonce)).toBe(true);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...ok, ch: -1 }), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...ok, line: undefined, ch: 34 }), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...ok, line: 0 }), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...ok, line: "18" }), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...ok, path: "" }), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...ok, diff: true }), nonce)).toBe(false);
    const pdf = { type: "atelier-open-file", nonce, path: "/Users/t/these/livre.pdf", annot: "1766840000000-3" };
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", pdf), nonce)).toBe(true);
    for (const annot of ["", 3, "a".repeat(5000)]) expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...pdf, annot }), nonce)).toBe(false);
  });

  it("accepte une sélection Quick Ask venue d'un éditeur", () => {
    const e = msg("http://127.0.0.1:19000", {
      type: "atelier-quick-ask",
      nonce,
      text: "zone-specific",
      around: "Cell intercepts and slopes follow zone-specific distributions:",
      path: "manuscript/methods_en.tex",
      page: "L120-124",
    });
    expect(isTrustedAtelierMessage(e, nonce)).toBe(true);
  });

  it("refuse une sélection Quick Ask portant une clé inconnue", () => {
    const e = msg("http://127.0.0.1:19000", {
      type: "atelier-quick-ask",
      nonce,
      text: "zone-specific",
      commande: "rm -rf /",
    });
    expect(isTrustedAtelierMessage(e, nonce)).toBe(false);
  });

  it("accepte un résultat show borné et refuse les clés ou chemins invalides", () => {
    const valid = {
      type: "atelier-gallery-result",
      nonce,
      ok: true,
      action: "show",
      projectRoot: "/Users/test/projet",
      requestId: "req-1",
      matched: ["figures/a.png"],
      missing: ["figures/b.png"],
    };
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", valid), nonce)).toBe(true);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...valid, extra: true }), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", { ...valid, matched: [""] }), nonce)).toBe(false);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", {
      ...valid, action: "compare", requestId: "req-compare", applied: true,
    }), nonce)).toBe(true);
    expect(isTrustedAtelierMessage(msg("http://127.0.0.1:19000", {
      ...valid, action: "delete",
    }), nonce)).toBe(false);
  });
});

// plan 062 étape 5 : le jeton galerie (accès hors-projet) transite par le
// fragment de l'URL de navigation, jamais par la query — jamais envoyé au
// serveur dans la requête initiale, jamais dans les logs/l'historique.
describe("withAtelierToken", () => {
  it("place le jeton dans le fragment, jamais dans la query", () => {
    const url = withAtelierToken("http://127.0.0.1:19000/.fig_thumbs/latex_studio.html?path=x", "sekret");
    const parsed = new URL(url);
    expect(parsed.search).toBe("?path=x");
    expect(parsed.searchParams.has("token")).toBe(false);
    expect(parsed.hash).toContain("atelier_token=sekret");
  });

  it("coexiste avec un nonce déjà posé dans le fragment", () => {
    const url = withAtelierToken("http://127.0.0.1:19000/x.html#atelier_nonce=abc", "sekret");
    const params = new URLSearchParams(url.split("#")[1]);
    expect(params.get("atelier_nonce")).toBe("abc");
    expect(params.get("atelier_token")).toBe("sekret");
  });
});

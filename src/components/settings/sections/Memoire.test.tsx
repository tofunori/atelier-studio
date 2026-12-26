import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Memoire, type Requete } from "./Memoire";
import { SettingsSheet } from "../SettingsSheet";
import SettingsPage from "../SettingsPage";
import { setLanguage } from "../../../lib/i18n";
import type { ReponseMemoire, Souvenir } from "../../../lib/memoire";
import { DEFAULT_SETTINGS } from "../../../lib/settings";
import { renderUi } from "../../../test/render";

// Seul le démontage de la rubrique Mémoire nous intéresse ici.
vi.mock("./General", () => ({ default: () => <p>Autre rubrique</p> }));

afterEach(cleanup);
beforeEach(() => setLanguage("fr"));

const souvenir: Souvenir = {
  id: "mem_1", projectRoot: "/t/Chapitre1-Albedo", text: "Le dépôt vient de FireWork moins noFire.",
  origin: { kind: "claude-science", sourceProject: "Analyses Feux-Albédo" },
  createdAt: "2026-09-01T00:00:00.000Z", updatedAt: "2026-09-01T00:00:00.000Z",
};

function faux(reponses: Record<string, unknown> = {}) {
  return vi.fn<Requete>(async (type) => {
    if (type === "memoryList") return { ok: true, items: [souvenir], total: 1, counts: { "/t/Chapitre1-Albedo": 1 } };
    return { ok: true, ...(reponses[type] as object) };
  });
}

const reglages = { injection: true, extraction: false };
const second: Souvenir = { ...souvenir, id: "mem_2", text: "Autre donnée" };
const autre = "/t/Autre";
const panneau = (requete: Requete | null, projetActif = souvenir.projectRoot) => (
  <Memoire reglages={reglages} onReglages={() => {}} projets={[souvenir.projectRoot, autre]}
    projetActif={projetActif} requete={requete} />
);
const saisir = (value: string) => fireEvent.change(screen.getByLabelText("Souvenir"), { target: { value } });
const champ = () => (screen.getByLabelText("Souvenir") as HTMLTextAreaElement).value;
const ajouter = () => fireEvent.click(screen.getByText("Ajouter"));
const reprendre = () => fireEvent.click(screen.getByText(/^Reprendre/));
const modifier = (m: Souvenir) => fireEvent.click(screen.getByLabelText(`Modifier — ${m.text}`));
async function filtrer(nom: RegExp) {
  fireEvent.click(screen.getByLabelText("Projet"));
  const option = await screen.findByRole("option", { name: nom });
  fireEvent.pointerDown(option);
  fireEvent.pointerUp(option);
  fireEvent.click(option);
}

function reponseDifferee() {
  let resoudre!: (valeur: ReponseMemoire) => void;
  const attente = new Promise<ReponseMemoire>((resolve) => { resoudre = resolve; });
  return { attente, resoudre: (valeur: ReponseMemoire) => act(async () => { resoudre(valeur); }) };
}

describe("Réglages › Mémoire", () => {
  it("ne rattache jamais un ajout en cours au projet qui vient de remplacer le projet actif", async () => {
    const requete = vi.fn<Requete>(async type => type === "memorySave"
      ? { ok: true, memory: { ...souvenir, text: "Confidentiel A" } } : { items: [], total: 0 });
    const { rerender } = render(panneau(requete));
    ajouter();
    saisir("Confidentiel A");
    rerender(panneau(requete, autre));
    expect(screen.queryByLabelText("Souvenir")).toBeNull();
    expect(screen.queryByText(/^Reprendre/)).toBeNull();
    ajouter();
    expect(champ()).toBe("");
    saisir("Confidentiel B");
    rerender(panneau(requete));
    reprendre();
    expect(champ()).toBe("Confidentiel A");
    fireEvent.click(screen.getByText("Enregistrer"));
    await waitFor(() => expect(requete).toHaveBeenCalledWith("memorySave", {
      memory: { text: "Confidentiel A", projectRoot: souvenir.projectRoot }, origin: { kind: "manual" },
    }));
    rerender(panneau(requete, autre));
    reprendre();
    expect(champ()).toBe("Confidentiel B");
  });
  it("liste les souvenirs du projet actif avec leur origine", async () => {
    const requete = faux();
    render(<Memoire reglages={reglages} onReglages={() => {}} projets={["/t/Chapitre1-Albedo"]}
      projetActif="/t/Chapitre1-Albedo" requete={requete} />);
    await waitFor(() => expect(screen.getByText(souvenir.text)).toBeTruthy());
    expect(requete).toHaveBeenCalledWith("memoryList", expect.objectContaining({ projectRoot: "/t/Chapitre1-Albedo" }));
    expect(screen.getByText("Claude Science · Analyses Feux-Albédo")).toBeTruthy();
  });

  it("l'extraction est un interrupteur à part, coupé par défaut", () => {
    const onReglages = vi.fn();
    render(<Memoire reglages={reglages} onReglages={onReglages} projets={[]} requete={null} />);
    fireEvent.click(screen.getByRole("switch", { name: "Proposer des souvenirs en fin de tour" }));
    expect(onReglages).toHaveBeenCalledWith({ injection: true, extraction: true });
  });

  it("corrige et efface un souvenir", async () => {
    const nouvelle = { ...souvenir, text: "Dépôt : FireWork − noFire." };
    let items = [souvenir];
    const requete = vi.fn<Requete>(async (type) => {
      if (type === "memorySave") { items = [nouvelle]; return { ok: true, memory: nouvelle }; }
      if (type === "memoryDelete") { items = []; return { ok: true, removed: 1 }; }
      return { items, total: items.length };
    });
    render(<Memoire reglages={reglages} onReglages={() => {}} projets={[]} requete={requete} />);
    await waitFor(() => expect(screen.getByText(souvenir.text)).toBeTruthy());
    modifier(souvenir);
    saisir(nouvelle.text);
    fireEvent.click(screen.getByText("Enregistrer"));
    await waitFor(() => expect(requete).toHaveBeenCalledWith("memorySave", expect.objectContaining({
      memory: { id: "mem_1", text: nouvelle.text, projectRoot: "/t/Chapitre1-Albedo" },
      expected: { projectRoot: souvenir.projectRoot, text: souvenir.text },
    })));
    const effacer = await screen.findByRole("button", { name: `Effacer — ${nouvelle.text}` });
    fireEvent.click(effacer);
    const dialogue = await screen.findByRole("alertdialog");
    expect(dialogue.textContent).toContain(nouvelle.text);
    fireEvent.click(within(dialogue).getByRole("button", { name: "Annuler" }));
    expect(requete).not.toHaveBeenCalledWith("memoryDelete", expect.anything());
    fireEvent.click(effacer);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Effacer" }));
    expect(requete).toHaveBeenCalledWith("memoryDelete", {
      ids: ["mem_1"], expected: { projectRoot: souvenir.projectRoot, text: nouvelle.text },
    });
    await waitFor(() => expect(screen.queryByText(nouvelle.text)).toBeNull());
  });

  it("isole chaque modification et l'ajout, puis replace le focus sur la bonne ligne après Annuler", async () => {
    const requete = vi.fn<Requete>(async () => ({ items: [souvenir, second], total: 2 }));
    render(panneau(requete));
    await screen.findByText(souvenir.text);
    modifier(souvenir);
    saisir("Texte du premier souvenir");
    modifier(second);
    expect(champ()).toBe(second.text);
    saisir("Texte du second");
    ajouter();
    saisir("Proposition");
    modifier(souvenir);
    expect(champ()).toBe("Texte du premier souvenir");
    fireEvent.click(screen.getByText("Annuler"));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: `Modifier — ${souvenir.text}` }));
    modifier(second);
    expect(champ()).toBe("Texte du second");
    ajouter();
    expect(champ()).toBe("Proposition");
    expect((screen.getByLabelText(`Effacer — ${second.text}`) as HTMLButtonElement).disabled).toBe(true);
    modifier(souvenir);
    expect(champ()).toBe(souvenir.text);
    expect(requete).toHaveBeenCalledTimes(1);
  });

  it("ne retient aucun brouillon après simple lecture, ouverture d'un ajout vide ou retour au texte initial", async () => {
    const requete = vi.fn<Requete>(async () => ({ items: [souvenir, second], total: 2 }));
    render(panneau(requete));
    await screen.findByText(souvenir.text);
    modifier(souvenir);
    modifier(second);
    ajouter();
    modifier(souvenir);
    saisir("Changement annulé");
    saisir(souvenir.text);
    modifier(second);
    expect(screen.queryByText("Brouillons non enregistrés")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Reprendre/ })).toBeNull();
  });

  it("conserve la portée globale lors d'un filtre et ignore une ancienne liste en retard", async () => {
    const avant = reponseDifferee();
    const global = { ...souvenir, text: "Note partagée", projectRoot: "" };
    const requete = vi.fn<Requete>(async (type, payload) => {
      if (type === "memorySave") return { ok: true, memory: { ...global, text: "Texte partagé" } };
      if (payload?.projectRoot === souvenir.projectRoot) return avant.attente;
      return { items: [global], total: 1 };
    });
    render(panneau(requete));
    await waitFor(() => expect(requete).toHaveBeenCalledTimes(1));
    await filtrer(/^Tous les projets/);
    await screen.findByText(global.text);
    await avant.resoudre({ items: [souvenir], total: 1 });
    expect(screen.queryByText(souvenir.text)).toBeNull();
    modifier(global);
    saisir("Texte partagé");
    await filtrer(/^Tous les souvenirs/);
    reprendre();
    expect(champ()).toBe("Texte partagé");
    fireEvent.click(screen.getByText("Enregistrer"));
    expect(requete).toHaveBeenCalledWith("memorySave", expect.objectContaining({
      memory: { id: global.id, text: "Texte partagé", projectRoot: "" },
      expected: { projectRoot: null, text: global.text },
    }));
    await waitFor(() => expect(screen.queryByLabelText("Souvenir")).toBeNull());
  });

  it("ne ferme pas la seconde saisie à la réception tardive du premier accusé", async () => {
    const avant = reponseDifferee();
    const requete = vi.fn<Requete>(async type => type === "memorySave"
      ? avant.attente : { items: [souvenir, second], total: 2 });
    render(panneau(requete));
    await screen.findByText(souvenir.text);
    modifier(souvenir);
    saisir("Premier");
    fireEvent.click(screen.getByText("Enregistrer"));
    fireEvent.click(screen.getByText("Enregistrer"));
    expect(requete.mock.calls.filter(([type]) => type === "memorySave")).toHaveLength(1);
    modifier(second);
    saisir("Suite");
    await avant.resoudre({ ok: true, memory: { ...souvenir, text: "Premier" } });
    expect(champ()).toBe("Suite");
    expect(screen.queryByRole("button", { name: /^Reprendre/ })).toBeNull();
  });

  it("isole le refus d'une correction tardive, même en présence du même identifiant dans un autre projet", async () => {
    const avant = reponseDifferee();
    const nouvelle = { ...souvenir, projectRoot: autre, text: "Fiche déplacée" };
    const requete = vi.fn<Requete>(async (type, payload) => {
      if (type === "memorySave") return avant.attente;
      return { items: [payload?.projectRoot === autre ? nouvelle : souvenir], total: 1 };
    });
    const { rerender } = render(panneau(requete));
    await screen.findByText(souvenir.text);
    modifier(souvenir);
    saisir("Saisie privée dans le premier projet");
    fireEvent.click(screen.getByText("Enregistrer"));
    rerender(panneau(requete, autre));
    await screen.findByText(nouvelle.text);
    modifier(nouvelle);
    expect(champ()).toBe(nouvelle.text);
    saisir("Autre saisie");
    await avant.resoudre({ ok: false, error: "memory_conflict" });
    expect(champ()).toBe("Autre saisie");
    expect(screen.queryByText(/Ce souvenir a changé ailleurs/)).toBeNull();
    rerender(panneau(requete));
    reprendre();
    expect(champ()).toBe("Saisie privée dans le premier projet");
    expect(screen.getByText(/Ce souvenir a changé ailleurs/)).toBeTruthy();
    rerender(panneau(requete, autre));
    reprendre();
    expect(champ()).toBe("Autre saisie");
  });

  it.each([
    ["pas de fiche", { ok: true }],
    ["identifiant différent", { ok: true, memory: { ...second, text: "Correction" } }],
    ["texte différent", { ok: true, memory: souvenir }],
    ["projet différent", { ok: true, memory: { ...souvenir, projectRoot: autre, text: "Correction" } }],
  ] as const)("conserve la saisie tant que le serveur ne confirme pas la bonne écriture (%s)", async (_, reponse) => {
    const requete = faux({ memorySave: reponse });
    render(panneau(requete));
    await screen.findByText(souvenir.text);
    modifier(souvenir);
    saisir("Correction");
    fireEvent.click(screen.getByText("Enregistrer"));
    await screen.findByText(/Enregistrement non confirmé/);
    expect(champ()).toBe("Correction");
    expect((screen.getByLabelText("Souvenir") as HTMLTextAreaElement).readOnly).toBe(false);
  });

  it("permet de corriger puis retenter un ajout refusé après une déconnexion", async () => {
    const requete = vi.fn<Requete>(async type => {
      if (type === "memorySave") throw new Error("transport coupé");
      return { items: [] };
    });
    const { rerender } = render(panneau(requete));
    ajouter();
    saisir("Brouillon");
    fireEvent.click(screen.getByText("Enregistrer"));
    await waitFor(() => expect((screen.getByLabelText("Souvenir") as HTMLTextAreaElement).readOnly).toBe(false));
    rerender(panneau(null));
    expect(champ()).toBe("Brouillon");
    expect((screen.getByRole("button", { name: "Enregistrer" }) as HTMLButtonElement).disabled).toBe(true);
    saisir("Texte final");
    const reconnecte = faux({ memorySave: { memory: { ...souvenir, text: "Texte final" } } });
    rerender(panneau(reconnecte));
    fireEvent.click(screen.getByText("Enregistrer"));
    expect(reconnecte).toHaveBeenCalledWith("memorySave", {
      memory: { projectRoot: souvenir.projectRoot, text: "Texte final" }, origin: { kind: "manual" },
    });
    await waitFor(() => expect(screen.queryByLabelText("Souvenir")).toBeNull());
  });

  it("peut reprendre en ajout une fiche refusée et disparue des résultats, sans autre écriture implicite", async () => {
    let items = [souvenir];
    const requete = vi.fn<Requete>(async (type, payload) => {
      if (type === "memorySave") {
        if (payload?.expected) {
          items = [];
          return { ok: false, error: "memory_conflict" };
        }
        return { ok: true, memory: { ...souvenir, id: "mem_3", text: "Texte repris" } };
      }
      return { items, total: items.length };
    });
    const { rerender } = render(panneau(requete));
    await screen.findByText(souvenir.text);
    modifier(souvenir);
    saisir("Texte repris");
    fireEvent.click(screen.getByText("Enregistrer"));
    await screen.findByText(/Ce souvenir a changé ailleurs/);
    rerender(panneau(requete, autre));
    expect(screen.queryByText(/Ce souvenir a changé ailleurs/)).toBeNull();
    rerender(panneau(requete));
    reprendre();
    expect(champ()).toBe("Texte repris");
    fireEvent.click(screen.getByText("En faire un nouveau souvenir"));
    expect(champ()).toBe("Texte repris");
    expect(requete.mock.calls.filter(([type]) => type === "memorySave")).toHaveLength(1);
    fireEvent.click(screen.getByText("Enregistrer"));
    expect(requete).toHaveBeenCalledWith("memorySave", {
      memory: { text: "Texte repris", projectRoot: souvenir.projectRoot }, origin: { kind: "manual" },
    });
    await waitFor(() => expect(screen.queryByLabelText("Souvenir")).toBeNull());
    expect(screen.queryByText("Brouillons non enregistrés")).toBeNull();
  });

  it("propose la copie du texte refusé et préserve une proposition déjà en cours", async () => {
    const writeText = vi.fn(async () => {});
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    try {
      render(panneau(faux({ memorySave: { ok: false, error: "memory_conflict" } })));
      await screen.findByText(souvenir.text);
      ajouter();
      saisir("Proposition en cours");
      modifier(souvenir);
      saisir("Texte refusé");
      fireEvent.click(screen.getByText("Enregistrer"));
      await screen.findByText(/Ce souvenir a changé ailleurs/);
      expect(screen.queryByText("En faire un nouveau souvenir")).toBeNull();
      await act(async () => { fireEvent.click(screen.getByText("Copier")); });
      expect(writeText).toHaveBeenCalledWith("Texte refusé");
      ajouter();
      expect(champ()).toBe("Proposition en cours");
      reprendre();
      expect(champ()).toBe("Texte refusé");
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  const ws = {
    readyState: 1,
    send(raw: string) {
      const { type, requestId } = JSON.parse(raw);
      if (type !== "memoryList") throw new Error(type);
      window.dispatchEvent(new CustomEvent("memoire-reponse", {
        detail: { requestId, items: [souvenir], total: 1 },
      }));
    },
  } as WebSocket;
  const feuille = (open: boolean) => (
    <SettingsSheet open={open} onClose={vi.fn()} onChange={vi.fn()} settings={DEFAULT_SETTINGS}
      initialSection="memoire" projectRoot={souvenir.projectRoot} ws={ws} />
  );

  it("retrouve le brouillon après une recherche ou un changement de rubrique des réglages", async () => {
    renderUi(feuille(true));
    await screen.findByText(souvenir.text);
    expect(screen.queryByText("Modifications enregistrées automatiquement.")).toBeNull();
    modifier(souvenir);
    saisir("Texte privé");
    const recherche = screen.getByLabelText("Rechercher un réglage…");
    fireEvent.change(recherche, { target: { value: "Général" } });
    expect(screen.queryByLabelText("Souvenir")).toBeNull();
    fireEvent.change(recherche, { target: { value: "" } });
    reprendre();
    expect(champ()).toBe("Texte privé");
    fireEvent.click(screen.getByText("Général"));
    await screen.findByText("Autre rubrique");
    expect(screen.queryByLabelText("Souvenir")).toBeNull();
    fireEvent.click(screen.getByText("Mémoire"));
    reprendre();
    expect(champ()).toBe("Texte privé");
  });

  it("retrouve le brouillon après fermeture de la feuille, dans cette fenêtre seulement", async () => {
    const { rerender, unmount } = renderUi(feuille(true));
    await screen.findByText(souvenir.text);
    modifier(souvenir);
    saisir("Texte privé");
    rerender(feuille(false));
    await waitFor(() => expect(screen.queryByLabelText("Souvenir")).toBeNull());
    rerender(feuille(true));
    await screen.findByText("Brouillons non enregistrés");
    reprendre();
    expect(champ()).toBe("Texte privé");
    unmount();
    renderUi(feuille(true));
    await screen.findByText(souvenir.text);
    expect(screen.queryByText("Brouillons non enregistrés")).toBeNull();
    modifier(souvenir);
    expect(champ()).toBe(souvenir.text);
  });

  it("Échap annule la confirmation sans quitter les réglages autonomes", async () => {
    const onClose = vi.fn();
    renderUi(<SettingsPage onClose={onClose} onChange={vi.fn()} settings={DEFAULT_SETTINGS}
      initialSection="memoire" projectRoot={souvenir.projectRoot} ws={ws} />);
    await screen.findByText(souvenir.text);
    fireEvent.click(screen.getByLabelText(`Effacer — ${souvenir.text}`));
    const dialogue = await screen.findByRole("alertdialog");
    const annuler = within(dialogue).getByRole("button", { name: "Annuler" });
    annuler.focus();
    fireEvent.keyDown(annuler, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText(souvenir.text)).toBeTruthy();
  });

  it("garde la version actuelle après le refus d’effacement d'une ancienne version", async () => {
    let actuel = souvenir;
    const requete = vi.fn<Requete>(async type => {
      if (type === "memoryDelete") {
        actuel = { ...souvenir, text: "Version de l’autre fenêtre" };
        return { ok: false, error: "memory_conflict" };
      }
      return { items: [actuel], total: 1 };
    });
    render(panneau(requete));
    await screen.findByText(souvenir.text);
    fireEvent.click(screen.getByLabelText(`Effacer — ${souvenir.text}`));
    const dialogue = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialogue).getByRole("button", { name: "Effacer" }));
    await screen.findByText("Version de l’autre fenêtre");
    expect(screen.getByText(/Ce souvenir a changé ailleurs/)).toBeTruthy();
    expect(requete).toHaveBeenCalledWith("memoryDelete", {
      ids: [souvenir.id], expected: { projectRoot: souvenir.projectRoot, text: souvenir.text },
    });
  });

  it("importe de Claude Science vers le projet choisi", async () => {
    const requete = faux({
      memoryClaudeSciencePreview: { projects: [
        { id: "p1", name: "Analyses Feux-Albédo", count: 7671, imported: 0, projectRoot: null },
        { id: "p2", name: "Demande de bourse", count: 111, imported: 0, projectRoot: null },
      ] },
      memoryClaudeScienceImport: { added: 7671, updated: 0, unchanged: 0 },
    });
    render(<Memoire reglages={reglages} onReglages={() => {}} projets={["/t/Chapitre1-Albedo"]} requete={requete} />);
    fireEvent.click(screen.getByRole("button", { name: "Choisir les projets" }));
    await waitFor(() => expect(screen.getByText("Demande de bourse")).toBeTruthy());
    fireEvent.click(screen.getByText("Importer"));
    await waitFor(() => expect(requete).toHaveBeenCalledWith("memoryClaudeScienceImport", {
      targets: [{ projectId: "p1", projectRoot: "/t/Chapitre1-Albedo" }],
    }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("7671 ajoutés"));
    expect(screen.getByRole("status").textContent).not.toContain("effacé");
  });

  it("le bilan d'un réimport dit combien de souvenirs effacés ont été ignorés", async () => {
    const requete = faux({
      memoryClaudeSciencePreview: { projects: [
        { id: "p1", name: "Analyses Feux-Albédo", count: 3, imported: 2, projectRoot: "/t/Chapitre1-Albedo" },
      ] },
      memoryClaudeScienceImport: { added: 0, updated: 0, unchanged: 2, forgotten: 1 },
    });
    render(<Memoire reglages={reglages} onReglages={() => {}} projets={["/t/Chapitre1-Albedo"]} requete={requete} />);
    fireEvent.click(screen.getByRole("button", { name: "Choisir les projets" }));
    await waitFor(() => expect(screen.getByText("Analyses Feux-Albédo")).toBeTruthy());
    fireEvent.click(screen.getByText("Importer"));
    await waitFor(() => expect(screen.getByRole("status").textContent)
      .toContain("1 effacé à la main, non réimporté"));
  });
});

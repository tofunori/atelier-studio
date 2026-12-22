// ResearchHome (plan 017) — RTL : actions principales, clavier natif,
// ouverture artefact, absence de sections vides, budget d'une action
// primaire, sidecar offline, texte long tronqué par CSS (title accessible).
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { ResearchHome, focusComposer, type ResearchHomeActions } from "./ResearchHome";
import Banner from "./Banner";
import { deriveResearchHomeModel, type ResearchHomeInputs } from "../lib/researchHome";
import { setLanguage, t } from "../lib/i18n";
import type { Thread } from "../lib/ws";
import {
  applySetupStatus,
  closeSetupWelcome,
  resetSetupEnvironmentForTests,
  setupEnvironmentSnapshot,
} from "../lib/setupEnvironment";
import { CLAUDE_MISSING, CLAUDE_READY, CODEX_MISSING, CODEX_READY, setupStatus } from "../test/fixtures/setupEnvironment";

afterEach(cleanup);
beforeEach(() => setLanguage("fr"));

const NOW = Date.parse("2026-07-09T18:00:00Z");
const PROJ = "/Users/tofunori/thesis";

function actions(overrides: Partial<ResearchHomeActions> = {}): ResearchHomeActions {
  return {
    onNewChat: vi.fn(),
    onOpenProject: vi.fn(),
    onResume: vi.fn(),
    onOpenArtefact: vi.fn(),
    onOpenGallery: vi.fn(),
    onOpenPalette: vi.fn(),
    onResumeSession: vi.fn(),
    ...overrides,
  };
}

function thread(partial: Partial<Thread> & { id: string }): Thread {
  return {
    projectRoot: PROJ, title: `T-${partial.id}`, provider: "claude", sessionId: null,
    status: "idle", updatedAt: "2026-07-09T17:30:00Z", ...partial,
  };
}

function model(partial: Partial<ResearchHomeInputs> = {}) {
  return deriveResearchHomeModel({
    activeProject: PROJ, projectName: "Thèse albédo", threads: [], events: {},
    workingSince: {}, usageByThread: {}, recentFiles: [],
    files: partial.files ?? partial.recentFiles ?? [],
    sidecar: "ready", atelierError: null, now: NOW, ...partial,
  });
}

describe("ResearchHome", () => {
  it("sans projet : démarrer une discussion", () => {
    const a = actions();
    render(<ResearchHome model={model({ activeProject: null })} actions={a} />);
    expect(screen.getByText(t("discussions.home"))).toBeInTheDocument();
    // le champ de message, juste dessous, EST l'action : aucun bouton ici
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(t("home.continue"))).toBeNull();
    expect(screen.queryByText("Démarrer")).toBeNull();
  });

  it("projet sans thread : Démarrer visible, hint neutre, pas de section À traiter ni Artefacts", () => {
    render(<ResearchHome model={model()} actions={actions()} />);
    expect(screen.getByText("Thèse albédo")).toBeInTheDocument();
    // demande Thierry (2026-07-10) : l'identité projet ne vit qu'au crumb —
    // le Home ne répète plus le chemin (nom conservé en sr-only pour le h1)
    expect(screen.queryByText("~/thesis")).toBeNull();
    expect(screen.getByText("Aucune conversation dans ce projet")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Démarrer" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "À traiter" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Artefacts récents" })).toBeNull();
  });

  it("l'en-tête ne porte AUCUNE action Nouveau chat (demande Thierry 2026-07-10)", () => {
    const { container } = render(
      <ResearchHome
        model={model({ threads: [thread({ id: "a", status: "done" })] })}
        actions={actions()}
      />,
    );
    // Démarrer et le panneau Projets portent déjà l'action
    expect(container.querySelector(".rh-head .ui-btn")).toBeNull();
    // budget d'UNE action primaire : « Reprendre », en relief sur la carte
    const primary = container.querySelectorAll(".ui-btn--primary");
    expect(primary).toHaveLength(1);
    expect(primary[0]).toHaveTextContent("Reprendre");
    expect(primary[0].closest(".rh-continue")).not.toBeNull();
  });

  it("Continuer : Reprendre appelle onResume avec thread + projet ; date relative jamais seule (ISO en title)", () => {
    const a = actions();
    render(
      <ResearchHome
        model={model({
          threads: [thread({ id: "a", status: "done", updatedAt: "2026-07-09T17:30:00Z" })],
          events: { a: [{ kind: "done", ok: true, result: "Figure 3 rewrappée" }] },
        })}
        actions={a}
      />,
    );
    expect(screen.getByText("Figure 3 rewrappée")).toBeInTheDocument();
    expect(screen.getByText("terminé")).toBeInTheDocument();
    expect(screen.getByTitle("2026-07-09T17:30:00Z")).toHaveTextContent("il y a 30 min");
    fireEvent.click(screen.getByRole("button", { name: "Reprendre" }));
    expect(a.onResume).toHaveBeenCalledWith("a", PROJ);
  });

  it("Continuer : « inactif » n'est pas affiché, l'heure suffit", () => {
    const { container } = render(
      <ResearchHome model={model({ threads: [thread({ id: "a", title: "Relecture ch. 3" })] })} actions={actions()} />,
    );
    expect(container.querySelector(".rh-continue .meta")).toHaveTextContent(/^Claude·il y a 30 min$/);
    // le nom de la conversation ouvre la page : aucun titre « Reprendre » au-dessus
    expect(container.querySelector(".rh-sec-continue h2")).toBeNull();
  });

  it("tour en cours : badge running, durée, « Revenir au thread »", () => {
    render(
      <ResearchHome
        model={model({
          threads: [thread({ id: "r", status: "running" })],
          workingSince: { r: NOW - 154_000 },
        })}
        actions={actions()}
      />,
    );
    expect(screen.getByText("en cours")).toBeInTheDocument();
    expect(screen.getByText("depuis 2 min")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Revenir au thread" })).toBeInTheDocument();
  });

  it("sidecar hors ligne sans bannière hôte : une seule notice, sans badge répété", () => {
    render(<ResearchHome model={model({ sidecar: "disconnected" })} actions={actions()} />);
    expect(screen.queryByText("connexion dégradée")).toBeNull();
    // Coupure = ton « avertissement » partout (GAP-20), plus une erreur.
    expect(screen.getByRole("status")).toHaveTextContent("Connexion à Atelier perdue");
  });

  it("la bannière du shell annonce seule la coupure ; les autres erreurs restent visibles", () => {
    render(<>
      <Banner connection text={t("app.sidecar-disconnected")} />
      <ResearchHome
        model={model({ sidecar: "disconnected", atelierError: "Galerie indisponible" })}
        actions={actions()}
        connectionNoticeHandled
      />
    </>);
    expect(screen.getAllByText(/Connexion à Atelier perdue/)).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent(t("app.sidecar-disconnected"));
    expect(screen.queryByText("connexion dégradée")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Galerie indisponible");
  });

  it("ne laisse pas de section À traiter vide quand le shell affiche déjà la connexion", () => {
    const offline = model({ sidecar: "disconnected" });
    const { rerender } = render(<ResearchHome model={offline} actions={actions()} connectionNoticeHandled />);
    expect(screen.queryByRole("region", { name: "À traiter" })).toBeNull();
    // Si la bannière est fermée, l'accueil reprend l'annonce de la coupure.
    rerender(<ResearchHome model={offline} actions={actions()} />);
    expect(screen.getByRole("status")).toHaveTextContent("Connexion à Atelier perdue");
  });

  it("démarrage à froid : squelette sobre, ni alerte, ni faux « aucune conversation »", () => {
    const { container } = render(<ResearchHome model={model({ sidecar: "connecting" })} actions={actions()} />);
    expect(container.querySelector(".rh-skeleton")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("connexion dégradée")).toBeNull();
    expect(screen.queryByText("Aucune conversation dans ce projet")).toBeNull();
    // la géométrie générale reste : Démarrer visible
    expect(screen.getByRole("region", { name: "Démarrer" })).toBeInTheDocument();
  });

  it("focusComposer : rend le focus au textarea du composer (convention après Reprendre)", async () => {
    const host = document.createElement("div");
    host.className = "composer";
    const ta = document.createElement("textarea");
    host.appendChild(ta);
    document.body.appendChild(host);
    try {
      focusComposer();
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      expect(document.activeElement).toBe(ta);
    } finally {
      host.remove();
    }
  });

  it("thread interrompu dans À traiter : message du record + Reprendre ciblé, sans doublon avec Continuer", () => {
    const a = actions();
    render(
      <ResearchHome
        model={model({
          threads: [
            // le plus récent occupe Continuer ; l'interrompu plus ancien va
            // dans À traiter (le même thread n'apparaît jamais aux deux endroits)
            thread({ id: "ok", title: "Relecture ch. 3", status: "done", updatedAt: "2026-07-09T17:45:00Z" }),
            thread({ id: "err", title: "Extraction MOD10A1", updatedAt: "2026-07-09T16:00:00Z" }),
          ],
          events: { err: [{ kind: "error", message: "CLI manquant" }] },
        })}
        actions={a}
      />,
    );
    const region = screen.getByRole("region", { name: "À traiter" });
    expect(region).toHaveTextContent("Extraction MOD10A1 — interrompu");
    expect(region).toHaveTextContent("CLI manquant");
    expect(within(region).queryByText("Relecture ch. 3")).toBeNull();
    fireEvent.click(within(region).getByRole("button", { name: "Reprendre" }));
    expect(a.onResume).toHaveBeenCalledWith("err", PROJ);
  });

  it("artefacts : lignes-boutons à clé stable, ouverture Atelier, source visible", () => {
    const a = actions();
    render(
      <ResearchHome
        model={model({
          recentFiles: ["figs/albedo_saisonnier_2024_final_v3.pdf", "scripts/extract.py"],
          // date du catalogue natif pour le premier ; le second n'en a pas
          recentFileTimes: { "figs/albedo_saisonnier_2024_final_v3.pdf": NOW - 12 * 60_000 },
        })}
        actions={a}
      />,
    );
    const row = screen.getByRole("button", { name: /albedo_saisonnier_2024_final_v3\.pdf/ });
    // le nom d'abord, son dossier en retrait, puis l'âge : le titre de la
    // section dit déjà « Modifiés récemment », la colonne n'en fait pas une phrase
    expect(row.querySelector(".path")!.firstElementChild).toHaveTextContent("albedo_saisonnier_2024_final_v3.pdf");
    expect(row.querySelector(".path")!.lastElementChild).toHaveTextContent(/^figs$/);
    expect(row.querySelector(".when")).toHaveTextContent(/^12 min$/);
    // le glyphe est celui des onglets : un PDF n'est pas dessiné comme une image
    expect(row.querySelector("svg")).toHaveAttribute("data-file-kind", "pdf");
    expect(row.querySelector(".when")).toHaveAttribute("title", new Date(NOW - 12 * 60_000).toISOString());
    expect(row).not.toHaveTextContent("figure");
    // sans date connue (ancien backend) : aucune colonne inventée
    expect(screen.getByRole("button", { name: /extract\.py/ }).querySelector(".when")).toBeNull();
    fireEvent.click(row);
    expect(a.onOpenArtefact).toHaveBeenCalledWith("figs/albedo_saisonnier_2024_final_v3.pdf");
    expect(row.title).toContain("figs/albedo_saisonnier_2024_final_v3.pdf");
  });

  it("Démarrer : les quatre vrais workflows sont câblés", () => {
    const a = actions();
    render(<ResearchHome model={model()} actions={a} />);
    // Sans conversation, « Nouveau chat » est porté par l'emplacement Continuer
    // (SHELL-17) et n'est pas répété dans Démarrer.
    const start = within(screen.getByRole("region", { name: "Démarrer" }));
    expect(start.queryByRole("button", { name: "Nouveau chat" })).toBeNull();
    fireEvent.click(within(screen.getByRole("region", { name: "Reprendre" })).getByRole("button", { name: "Nouveau chat" }));
    expect(a.onNewChat).toHaveBeenCalledTimes(1);
    fireEvent.click(start.getByRole("button", { name: "Rechercher un fichier…" }));
    expect(a.onOpenPalette).toHaveBeenCalledTimes(1);
    fireEvent.click(start.getByRole("button", { name: "Ouvrir la galerie" }));
    expect(a.onOpenGallery).toHaveBeenCalledTimes(1);
    fireEvent.click(start.getByRole("button", { name: "Reprendre une session" }));
    expect(a.onResumeSession).toHaveBeenCalledTimes(1);
  });

  it("ordre Tab suit la hiérarchie : primaire d'en-tête avant Reprendre avant les artefacts", () => {
    render(
      <ResearchHome
        model={model({
          threads: [thread({ id: "a", status: "done" })],
          recentFiles: ["notes.md"],
        })}
        actions={actions()}
      />,
    );
    const buttons = screen.getAllByRole("button");
    const labels = buttons.map((b) => b.textContent);
    const iResume = labels.findIndex((l) => l === "Reprendre");
    const iArtefact = labels.findIndex((l) => l?.includes("notes.md"));
    expect(iResume).toBeGreaterThanOrEqual(0);
    expect(iResume).toBeLessThan(iArtefact);
  });
});

describe("ResearchHome — premier lancement", () => {
  beforeEach(() => { localStorage.clear(); resetSetupEnvironmentForTests(); });
  afterEach(() => resetSetupEnvironmentForTests());

  it("aucun agent prêt : « Terminer la configuration » ouvre la fenêtre de bienvenue", () => {
    applySetupStatus(setupStatus([CLAUDE_MISSING, CODEX_MISSING]));
    closeSetupWelcome(); // ouverte d'office par ce premier setupStatus
    const a = actions();
    render(<ResearchHome model={model({ activeProject: null })} actions={a} />);
    expect(screen.getByText(t("setup.needed-home"))).toBeInTheDocument();
    // une seule action primaire : la configuration passe avant le chat
    expect(document.querySelectorAll(".ui-btn--primary")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: t("setup.finish-setup") }));
    expect(setupEnvironmentSnapshot().welcomeOpen).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: t("action.new-chat") }));
    expect(a.onNewChat).toHaveBeenCalledTimes(1);
  });

  it("dans un projet, l'avertissement vit dans « À traiter »", () => {
    applySetupStatus(setupStatus([CLAUDE_MISSING, CODEX_MISSING]));
    render(<ResearchHome model={model()} actions={actions()} />);
    const attention = within(screen.getByRole("region", { name: "À traiter" }));
    expect(attention.getByText(t("setup.needed-home"))).toBeInTheDocument();
    expect(attention.getByRole("button", { name: t("setup.finish-setup") })).toBeInTheDocument();
  });

  it("cas de l'auteur (agents prêts) ou serveur muet : rien de plus", () => {
    const { unmount } = render(<ResearchHome model={model({ activeProject: null })} actions={actions()} />);
    expect(screen.queryByRole("button", { name: t("setup.finish-setup") })).toBeNull();
    unmount();
    applySetupStatus(setupStatus([CLAUDE_READY, CODEX_READY]));
    render(<ResearchHome model={model()} actions={actions()} />);
    expect(screen.queryByRole("button", { name: t("setup.finish-setup") })).toBeNull();
    expect(screen.queryByText(t("setup.needed-home"))).toBeNull();
  });
});

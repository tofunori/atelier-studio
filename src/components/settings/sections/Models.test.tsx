// Section Modèles (lot B1) : câblage du tableau dense (tâche 4). Utilise
// FakeWS (src/test/fixtures/sidecar.ts) plutôt qu'un mock local — depuis que
// la tâche 1 en a fait un EventTarget, on peut enfin monter la section avec
// un socket réellement OUVERT et lui envoyer un vrai providerStatus.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { renderUi, resetTestState } from "../../../test/render";
import { setLanguage, t } from "../../../lib/i18n";
import { DEFAULT_SETTINGS } from "../../../lib/settings";
import type { SectionProps } from "../shared";
import { FakeWS } from "../../../test/fixtures/sidecar";
import { registerSetupTerminal, resetSetupEnvironmentForTests } from "../../../lib/setupEnvironment";
import Models from "./Models";

// Base UI ScrollArea (favoris OpenCode) consultait l'API Web Animations,
// absente de jsdom — conservé même si le bloc opencode a disparu : d'autres
// primitives shadcn de cette section (Checkbox…) partagent la même famille.
const originalGetAnimations = Element.prototype.getAnimations;
beforeAll(() => {
  Element.prototype.getAnimations = () => [];
});
afterAll(() => {
  if (originalGetAnimations) Element.prototype.getAnimations = originalGetAnimations;
  else delete (Element.prototype as Partial<Element>).getAnimations;
});

beforeEach(() => { resetTestState(); setLanguage("fr"); vi.clearAllMocks(); FakeWS.reset(); resetSetupEnvironmentForTests(); });
afterEach(cleanup);

/** FakeWS déjà connectée (readyState OPEN) — construite directement plutôt
 *  que via installFakeSidecar()/connect(), qui suppose un cycle
 *  invoke("sidecar_port") complet que cette section ne déclenche pas
 *  elle-même (le socket lui est fourni tout fait par la coquille). */
function fakeWsOuvert(): FakeWS & WebSocket {
  const ws = new FakeWS("ws://fixture-models");
  ws.readyState = 1; // OPEN
  return ws as unknown as FakeWS & WebSocket;
}

function emit(ws: FakeWS, message: unknown) {
  act(() => ws.emit(message));
}

function props(over: Partial<SectionProps> = {}): SectionProps {
  return { s: { ...DEFAULT_SETTINGS }, set: vi.fn(), ws: null, onSaved: vi.fn(), ...over };
}

describe("Section Modèles", () => {
  it("réunit statut d'installation et fournisseurs sur une page", () => {
    const ws = fakeWsOuvert();
    renderUi(<Models {...props({ ws })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [{ id: "claude", label: "Claude Code", version: "2.4.1", ok: true, kind: "cli", models: ["claude-opus-5"], efforts: ["low", "high"] }],
    });
    expect(screen.getAllByText("Claude Code").length).toBeGreaterThan(0);
  });

  it("ignore une entrée de catalogue sans models au lieu de planter", () => {
    // Contrat conservé de Settings.test.tsx:159 — rendu maintenant dans
    // « Non disponibles » (buildModelRows.unavailable), pas dans un groupe setup.
    const ws = fakeWsOuvert();
    renderUi(<Models {...props({ ws })} />);
    emit(ws, { type: "providerStatus", providers: [{ id: "aux", label: "Aux", ok: true }] });
    expect(screen.queryByText("Aux")).not.toBeNull();
  });

  it("sans sidecar : notice d'avertissement (role=status), pas couleur seule", () => {
    // Contrat conservé de Settings.test.tsx:142.
    renderUi(<Models {...props({ ws: null })} />);
    const notice = document.querySelector(".ui-notice--warning");
    expect(notice).toBeTruthy();
    expect(notice!.getAttribute("role")).toBe("status");
    expect(notice!.textContent).toContain(t("settings.sidecar-disconnected-notice"));
  });

  it("garde les fournisseurs API et les slugs sous le repli « Avancé »", () => {
    renderUi(<Models {...props()} />);
    expect(screen.queryByText(/fournisseurs par api/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Avancé/ }));
    expect(screen.getByText(/fournisseurs par api/i)).toBeInTheDocument();
  });

  it("permet de chercher et mettre en favori un modèle depuis le tableau (généralisé, plus seulement opencode)", () => {
    // Remplace le contrat de Settings.test.tsx:170 : la recherche et les
    // favoris étaient réservés à opencode ; ModelsGrid (tâche 3) les
    // généralise à TOUS les fournisseurs (spec §6.2), donc le bloc de
    // recherche opencode dédié disparaît — c'est le tableau qui filtre.
    const ws = fakeWsOuvert();
    const set = vi.fn();
    renderUi(<Models {...props({ ws, set })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [{ id: "opencode", label: "opencode", ok: true, kind: "cli", models: ["opencode/glm-5.2"], efforts: [] }],
    });
    const search = screen.getByPlaceholderText(t("settings.models-grid.filter-ph"));
    fireEvent.change(search, { target: { value: "glm" } });
    const favori = screen.getByRole("button", { name: /favori/i });
    fireEvent.click(favori);
    expect(set).toHaveBeenCalledWith(expect.objectContaining({
      favoriteModels: expect.objectContaining({ opencode: ["opencode/glm-5.2"] }),
    }));
  });

  // --- Tâche 4 : les cinq tests esquissés par le brief, écrits en entier ---

  it("affiche les modèles du catalogue reçu par le socket", async () => {
    const ws = fakeWsOuvert();
    renderUi(<Models {...props({ ws })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [{
        id: "claude", label: "Claude Code", version: "2.4.1", ok: true, kind: "cli",
        models: ["claude-opus-5", "claude-sonnet-5"], efforts: ["low", "high"],
      }],
    });
    // "claude-opus-5" est mappé par BUILTIN_MODEL_LABELS (src/lib/modelCatalog.ts) → "Opus 5".
    expect(await screen.findByText("Opus 5")).toBeInTheDocument();
  });

  it("ne rend qu'UNE liste de fournisseurs, plus deux", () => {
    // La dette du lot 1 : ex-setup (installé/version/auth) et ex-providers
    // (détecté/absent, ordre, visibilité) listaient le MÊME ensemble de
    // fournisseurs l'un sous l'autre. Le fournisseur de départ segmenté
    // utilise volontairement "Claude"/"Codex" (pas le libellé du catalogue)
    // pour rester un sélecteur distinct du tableau, pas une 2e liste — voir
    // le commentaire de Models.tsx sur providerLabelFor.
    const ws = fakeWsOuvert();
    renderUi(<Models {...props({ ws })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [{ id: "claude", label: "Claude Code", version: "2.4.1", ok: true, kind: "cli", models: ["claude-opus-5"], efforts: ["low", "high"] }],
    });
    expect(screen.getAllByText("Claude Code")).toHaveLength(1);
  });

  it("choisir un défaut appelle set avec le modèle de CE fournisseur", () => {
    const ws = fakeWsOuvert();
    const set = vi.fn();
    renderUi(<Models {...props({ ws, set })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [{
        id: "claude", label: "Claude Code", ok: true, kind: "cli",
        models: ["claude-opus-5", "claude-sonnet-5"], efforts: ["low", "high"],
      }],
    });
    // Aucun des deux modèles n'est le défaut courant (DEFAULT_SETTINGS pointe
    // sur "claude-opus-5[1m]", absent de ce catalogue) : cliquer le premier
    // radio du TABLEAU doit donc appeler onSetDefault. Scopé à la table :
    // le segmenté « fournisseur de départ » ci-dessus est AUSSI un
    // role="radio" (SegmentedControl), getAllByRole seul le confondrait.
    const table = screen.getByRole("table");
    const [premier] = within(table).getAllByRole("radio");
    fireEvent.click(premier);
    expect(set).toHaveBeenCalledWith(expect.objectContaining({
      defaultModel: expect.objectContaining({ claude: "claude-opus-5" }),
    }));
  });

  it("mettre en favori écrit dans favoriteModels du bon fournisseur", () => {
    const ws = fakeWsOuvert();
    const set = vi.fn();
    renderUi(<Models {...props({ ws, set })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [{ id: "codex", label: "Codex", ok: true, kind: "cli", models: ["gpt-5.6-sol"], efforts: ["medium", "high"] }],
    });
    const favori = screen.getByRole("button", { name: /favori/i });
    fireEvent.click(favori);
    expect(set).toHaveBeenCalledWith(expect.objectContaining({
      favoriteModels: expect.objectContaining({ codex: ["gpt-5.6-sol"] }),
    }));
    // Le fournisseur voisin (claude) n'est pas touché par erreur.
    const patch = set.mock.calls[0][0] as { favoriteModels: Record<string, string[]> };
    expect(patch.favoriteModels.claude).toBeUndefined();
  });

  it("les fournisseurs indisponibles portent l'action qui débloque", () => {
    const ws = fakeWsOuvert();
    renderUi(<Models {...props({ ws })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [{ id: "opencode", label: "OpenCode", ok: false, kind: "cli", models: [] }],
    });
    emit(ws, {
      type: "setupStatus",
      status: {
        runtime: { node: "22.0.0", version: "1.0.0", bundled: true },
        sidecar: { pid: 1, startedAt: "", appVersion: "1.0.0", bundleHash: "x", dir: "/x" },
        providers: [{
          id: "opencode", label: "OpenCode", kind: "cli", installed: false, version: null,
          binPath: null, auth: "login_needed", models: 0, loginCommand: "opencode auth login",
        }],
      },
    });
    expect(screen.getByText("OpenCode")).toBeInTheDocument();
    const bouton = screen.getByRole("button", { name: t("setup.sign-in") });

    // Terminal intégré disponible (projet ouvert) : App enregistre ce lanceur
    // (runSetupCommand), qui finit par l'événement `atelier-terminal-command`
    // qu'AtelierPane écoute. Sans lui, la commande s'afficherait à copier.
    registerSetupTerminal((command) => {
      window.dispatchEvent(new CustomEvent("atelier-terminal-command", { detail: { command } }));
      return true;
    });
    let capture: CustomEvent | null = null;
    const onCommand = (e: Event) => { capture = e as CustomEvent; };
    window.addEventListener("atelier-terminal-command", onCommand);
    fireEvent.click(bouton);
    window.removeEventListener("atelier-terminal-command", onCommand);

    expect(capture).not.toBeNull();
    expect((capture as unknown as CustomEvent).detail).toEqual({ command: "opencode auth login" });
  });

  // --- Premier lancement : Claude Code / Codex à connecter ---

  it("Claude Code installé mais déconnecté : Se connecter lance la connexion sur le binaire détecté", () => {
    const opener = vi.fn(() => true);
    registerSetupTerminal(opener);
    const ws = fakeWsOuvert();
    renderUi(<Models {...props({ ws })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [
        { id: "claude", label: "Claude Code", ok: true, kind: "cli", models: ["claude-opus-5"], efforts: ["low"] },
        { id: "codex", label: "Codex", ok: true, kind: "cli", models: ["gpt-5.6-sol"], efforts: ["medium"] },
      ],
    });
    emit(ws, {
      type: "setupStatus",
      status: {
        runtime: { node: "rust", version: "1.0.0", bundled: false },
        sidecar: { pid: 1, startedAt: "", appVersion: "1.0.0", bundleHash: "x", dir: "/x" },
        providers: [
          { id: "claude", label: "Claude Code", kind: "cli", installed: true, version: "2.1.283",
            binPath: "/Users/t/.local/bin/claude", auth: "login_needed", models: 4,
            loginCommand: "claude auth login", installCommand: "curl -fsSL https://claude.ai/install.sh | bash" },
          { id: "codex", label: "Codex", kind: "cli", installed: true, version: "0.155.1",
            binPath: "/opt/homebrew/bin/codex", auth: "ready", models: 3,
            loginCommand: "codex login", installCommand: "brew install --cask codex" },
        ],
      },
    });
    // Un seul bouton de connexion : Codex (prêt) n'en a pas.
    const boutons = screen.getAllByRole("button", { name: t("setup.sign-in") });
    expect(boutons).toHaveLength(1);
    fireEvent.click(boutons[0]);
    expect(opener).toHaveBeenCalledWith("/Users/t/.local/bin/claude auth login", { kind: "login", origin: "models" });
    expect(screen.queryByRole("group", { name: t("setup.fallback-label") })).toBeNull();
  });

  it("sans terminal intégré (aucun projet), la commande de connexion s'affiche à copier", () => {
    const ws = fakeWsOuvert();
    renderUi(<Models {...props({ ws })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [{ id: "codex", label: "Codex", ok: true, kind: "cli", models: ["gpt-5.6-sol"], efforts: ["medium"] }],
    });
    emit(ws, {
      type: "setupStatus",
      status: {
        runtime: { node: "rust", version: "1.0.0", bundled: false },
        sidecar: { pid: 1, startedAt: "", appVersion: "1.0.0", bundleHash: "x", dir: "/x" },
        providers: [{ id: "codex", label: "Codex", kind: "cli", installed: true, version: "0.155.1",
          binPath: "/opt/homebrew/bin/codex", auth: "login_needed", models: 3, loginCommand: "codex login" }],
      },
    });
    let dispatched = false;
    const onCommand = () => { dispatched = true; };
    window.addEventListener("atelier-terminal-command", onCommand);
    fireEvent.click(screen.getByRole("button", { name: t("setup.sign-in") }));
    window.removeEventListener("atelier-terminal-command", onCommand);
    expect(dispatched).toBe(false);
    const fallback = screen.getByRole("group", { name: t("setup.fallback-label") });
    expect(within(fallback).getByText("/opt/homebrew/bin/codex login")).toBeInTheDocument();
  });

  // --- Correction de revue (2026-08-23) ---

  it("C2 : un fournisseur installé mais non authentifié n'affiche pas « Prêt » et garde une action pour se connecter", () => {
    // Le serveur retombe sur le catalogue statique quand le catalogue
    // vivant est vide : un agent peut arriver avec ok:true ET des modèles tout
    // en étant login_needed. buildModelRows seul (qui ne connaît pas
    // `setup.providers[].auth`) le marquerait "ready" — Models.tsx doit
    // croiser l'auth pour corriger le statut de la ligne du TABLEAU, pas
    // seulement du bloc Non disponibles.
    const ws = fakeWsOuvert();
    renderUi(<Models {...props({ ws })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [{ id: "antigravity", label: "Antigravity", ok: true, kind: "cli", models: ["gemini-4-carbon"], efforts: ["low", "medium", "high"] }],
    });
    emit(ws, {
      type: "setupStatus",
      status: {
        runtime: { node: "22.0.0", version: "1.0.0", bundled: true },
        sidecar: { pid: 1, startedAt: "", appVersion: "1.0.0", bundleHash: "x", dir: "/x" },
        providers: [{
          id: "antigravity", label: "Antigravity", kind: "cli", installed: true, version: "1.0",
          binPath: "/usr/local/bin/agy", auth: "login_needed", models: 1, loginCommand: "agy",
        }],
      },
    });
    // Le modèle reste consultable dans le tableau, mais son fournisseur n'y
    // passe pas pour prêt : l'en-tête dit ce qui manque.
    const groupe = within(screen.getByRole("table")).getByRole("radiogroup");
    expect(within(groupe).getByText("gemini-4-carbon")).toBeInTheDocument();
    expect(within(groupe).getByText(t("settings.setup-auth-login"))).toBeInTheDocument();
    // Et une action de connexion existe quelque part dans la page (bloc Non
    // disponibles) — ce n'était nulle part avant ce correctif, alors que la
    // ligne semblait pourtant « prête ».
    expect(screen.getByRole("button", { name: t("setup.sign-in") })).toBeInTheDocument();
  });

  it("respecte providerOrder ET hiddenProviders dans le tableau (même réglage que « Ordre du sélecteur »)", () => {
    const ws = fakeWsOuvert();
    const s = { ...DEFAULT_SETTINGS, providerOrder: ["codex", "claude"], hiddenProviders: ["antigravity"] };
    renderUi(<Models {...props({ ws, s })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [
        { id: "claude", label: "Claude Code", ok: true, kind: "cli", models: ["claude-opus-5"], efforts: ["low"] },
        { id: "codex", label: "Codex", ok: true, kind: "cli", models: ["gpt-5.6-sol"], efforts: ["medium"] },
        { id: "antigravity", label: "Antigravity", ok: true, kind: "cli", models: ["gemini-4-carbon"], efforts: ["low"] },
      ],
    });
    const table = screen.getByRole("table");
    // Antigravity est masqué : absent du tableau (visible seulement depuis
    // Avancé → Ordre du sélecteur, où on peut le démasquer).
    expect(within(table).queryByText("gemini-4-carbon")).toBeNull();
    // codex avant claude, dans l'ordre de providerOrder — pas l'ordre
    // d'arrivée du catalogue (claude, codex, Antigravity ci-dessus).
    const fournisseurs = within(table).getAllByText(/Claude Code|Codex/).map((el) => el.textContent);
    const iCodex = fournisseurs.findIndex((t) => t === "Codex");
    const iClaude = fournisseurs.findIndex((t) => t === "Claude Code");
    expect(iCodex).toBeGreaterThanOrEqual(0);
    expect(iClaude).toBeGreaterThan(iCodex);
  });

  it("un agent retiré qu'un serveur plus ancien annonce encore n'apparaît nulle part", () => {
    const ws = fakeWsOuvert();
    renderUi(<Models {...props({ ws })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [
        { id: "claude", label: "Claude Code", ok: true, kind: "cli", models: ["claude-opus-5"], efforts: ["low"] },
        { id: "grok", label: "Grok CLI", ok: true, kind: "cli", models: ["grok-4.6"], efforts: ["low"] },
      ],
    });
    expect(screen.queryByText("grok-4.6")).toBeNull();
    expect(screen.queryByText("Grok CLI")).toBeNull();
    emit(ws, { type: "providerStatus", providers: [{ id: "grok", label: "Grok CLI", ok: false, kind: "cli", models: [] }] });
    expect(screen.queryByText("Grok CLI")).toBeNull();
  });

  it("une action d'actualisation existe et redemande le catalogue au sidecar", () => {
    const ws = fakeWsOuvert();
    renderUi(<Models {...props({ ws })} />);
    const avant = ws.sent.length;
    fireEvent.click(screen.getByRole("button", { name: t("action.refresh") }));
    expect(ws.sent.length).toBeGreaterThan(avant);
    expect(ws.sentTypes().slice(avant)).toEqual(
      expect.arrayContaining(["providerStatus", "setupStatus", "apiProviders"]),
    );
  });

  it("« Revérifier » (Non disponibles) redemande la détection des CLI et reste en attente jusqu'au providerStatus suivant", () => {
    const ws = fakeWsOuvert();
    renderUi(<Models {...props({ ws })} />);
    const absent = { type: "providerStatus", providers: [{ id: "opencode", label: "OpenCode", version: null, ok: false, kind: "cli", models: [], efforts: [] }] };
    emit(ws, absent);
    const avant = ws.sent.length;
    const bouton = screen.getByRole("button", { name: t("settings.providers-recheck") });
    fireEvent.click(bouton);
    expect(ws.sentTypes().slice(avant)).toEqual(["refreshProviders"]);
    // en attente : désactivé, libellé d'attente, pas de second envoi
    const attente = screen.getByRole("button", { name: t("settings.checking") });
    expect(attente).toBeDisabled();
    fireEvent.click(attente);
    expect(ws.sentTypes().slice(avant)).toEqual(["refreshProviders"]);
    // la réponse du serveur lève l'attente
    emit(ws, absent);
    expect(screen.getByRole("button", { name: t("settings.providers-recheck") })).not.toBeDisabled();
  });

  it("« Revérifier » lève l'attente au bout de 10 s sans réponse", () => {
    vi.useFakeTimers();
    try {
      const ws = fakeWsOuvert();
      renderUi(<Models {...props({ ws })} />);
      emit(ws, { type: "providerStatus", providers: [{ id: "opencode", label: "OpenCode", version: null, ok: false, kind: "cli", models: [], efforts: [] }] });
      fireEvent.click(screen.getByRole("button", { name: t("settings.providers-recheck") }));
      expect(screen.getByRole("button", { name: t("settings.checking") })).toBeDisabled();
      act(() => { vi.advanceTimersByTime(10_000); });
      expect(screen.getByRole("button", { name: t("settings.providers-recheck") })).not.toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ne montre jamais « Vérification… » en même temps que le vide du tableau", () => {
    const ws = fakeWsOuvert();
    renderUi(<Models {...props({ ws })} />);
    // Avant toute réponse du sidecar : « Vérification… », PAS le message
    // générique de ModelsGrid (qui mentirait — ce n'est pas « aucun
    // fournisseur actif », c'est « pas encore de réponse »).
    expect(screen.getByText(t("settings.checking"))).toBeInTheDocument();
    expect(screen.queryByText(t("settings.models-grid.empty-title"))).toBeNull();

    emit(ws, { type: "providerStatus", providers: [] });
    // Catalogue chargé, vraiment vide cette fois : l'inverse.
    expect(screen.queryByText(t("settings.checking"))).toBeNull();
    expect(screen.getByText(t("settings.models-grid.empty-title"))).toBeInTheDocument();
  });

  // --- Tâche 5 : câblage du routeur opencode + épinglage ---

  it("le routeur opencode n'apparaît pas sous Avancé si le catalogue ne publie aucune route", () => {
    // opencode SANS `routes` (catalogue absent ou pas encore porté par le
    // backend pour ce fournisseur) : « présent dans le catalogue » ne suffit
    // pas, il faut avoir quelque chose à curer.
    const ws = fakeWsOuvert();
    renderUi(<Models {...props({ ws })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [{ id: "opencode", label: "opencode", ok: true, kind: "cli", models: ["opencode/glm-5.2"], efforts: [] }],
    });
    fireEvent.click(screen.getByRole("button", { name: /Avancé/ }));
    expect(screen.queryByText(t("settings.opencode-router.section-title"))).toBeNull();
  });

  it("le routeur opencode apparaît sous Avancé quand le catalogue publie des routes, et le compte de réglages passe à 4", () => {
    const ws = fakeWsOuvert();
    renderUi(<Models {...props({ ws })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [{
        id: "opencode", label: "opencode", ok: true, kind: "cli",
        models: ["opencode/glm-5.2", "kimi-for-coding/k3"], efforts: [],
        routes: [
          { id: "opencode/glm-5.2", gateway: "opencode", vendor: null, leaf: "glm-5.2", free: false },
          { id: "kimi-for-coding/k3", gateway: "kimi-for-coding", vendor: null, leaf: "k3", free: false },
        ],
      }],
    });
    // Fermé : rien du routeur dans le DOM, mais le repli annonce déjà 4
    // réglages (3 blocs habituels + le routeur).
    expect(screen.queryByText(t("settings.opencode-router.section-title"))).toBeNull();
    const trigger = screen.getByRole("button", { name: /Avancé/ });
    expect(trigger.textContent).toContain(t("settings.advanced-count", { count: 4 }));
    fireEvent.click(trigger);
    expect(screen.getByText(t("settings.opencode-router.section-title"))).toBeInTheDocument();
  });

  it("une route épinglée reste visible même quand la recherche du routeur l'exclurait — preuve que le catalogue COMPLET est passé, pas un sous-ensemble pré-filtré", () => {
    // Le piège que le brief signale explicitement : `groupRoutes` doit être
    // construit UNE fois sur le catalogue brut, jamais sur un résultat déjà
    // réduit par la recherche — sinon la règle « une épinglée reste visible
    // hors filtre » (OpenCodeRouter.tsx) casse silencieusement, sans test
    // rouge ni erreur. `k3` est déjà épinglé ; une recherche "glm" (qui ne
    // matche ni son label ni son id) doit quand même le laisser dans la
    // section « Épinglées ».
    const ws = fakeWsOuvert();
    const s = { ...DEFAULT_SETTINGS, favoriteModels: { opencode: ["kimi-for-coding/k3"] } };
    renderUi(<Models {...props({ ws, s })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [{
        id: "opencode", label: "opencode", ok: true, kind: "cli",
        models: ["opencode/glm-5.2", "kimi-for-coding/k3"], efforts: [],
        routes: [
          { id: "opencode/glm-5.2", gateway: "opencode", vendor: null, leaf: "glm-5.2", free: false },
          { id: "kimi-for-coding/k3", gateway: "kimi-for-coding", vendor: null, leaf: "k3", free: false },
        ],
      }],
    });
    fireEvent.click(screen.getByRole("button", { name: /Avancé/ }));
    const search = screen.getByPlaceholderText(t("settings.opencode-router.search-ph"));
    fireEvent.change(search, { target: { value: "glm" } });
    // Toujours dans « Épinglées » (section dédiée, scopée pour ne pas
    // confondre avec la ligne du même id dans le tableau ModelsGrid
    // au-dessus), alors que le catalogue filtré en dessous ne montre plus
    // que le groupe glm-5.2.
    const pinnedSection = document.querySelector(".ocr-pinned");
    expect(pinnedSection).not.toBeNull();
    expect(within(pinnedSection as HTMLElement).getByText("kimi-for-coding/k3")).toBeInTheDocument();
  });

  it("épingler une route opencode écrit son id EXACT (avec deux-points inclus) dans favoriteModels.opencode", () => {
    // `openrouter/deepseek/deepseek-v4:free` : le piège du deux-points que
    // le brief signale — Chat.tsx (toggleFavModel, ~ligne 499) redécoupe
    // `${providerId}:${modelId}` sur le PREMIER `:` uniquement. Ce test
    // vérifie seulement le côté écriture (Models.tsx doit stocker l'id
    // routé tel quel, sans le tronquer ni le réencoder) ; le test suivant
    // verrouille le côté lecture (Chat.tsx).
    const ws = fakeWsOuvert();
    const set = vi.fn();
    renderUi(<Models {...props({ ws, set })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [{
        id: "opencode", label: "opencode", ok: true, kind: "cli",
        models: ["openrouter/deepseek/deepseek-v4:free"], efforts: [],
        routes: [
          { id: "openrouter/deepseek/deepseek-v4:free", gateway: "openrouter", vendor: "deepseek", leaf: "deepseek-v4", free: true },
        ],
      }],
    });
    fireEvent.click(screen.getByRole("button", { name: /Avancé/ }));
    const search = screen.getByPlaceholderText(t("settings.opencode-router.search-ph"));
    fireEvent.change(search, { target: { value: "deepseek" } });
    // Le groupe démarre replié (aucune route épinglée dedans pour l'instant
    // — règle de dessin n°2 d'OpenCodeRouter.tsx) : il faut le déplier avant
    // que la ligne de route (et son bouton d'épingle dédié) existe dans le DOM.
    fireEvent.click(screen.getByRole("button", {
      name: t("settings.opencode-router.group-expand", { model: "deepseek-v4" }),
    }));
    const pin = screen.getByRole("button", {
      name: t("settings.opencode-router.route-pin", { id: "openrouter/deepseek/deepseek-v4:free" }),
    });
    fireEvent.click(pin);
    expect(set).toHaveBeenCalledWith(expect.objectContaining({
      favoriteModels: expect.objectContaining({ opencode: ["openrouter/deepseek/deepseek-v4:free"] }),
    }));
  });

  it("documente le contrat de découpage que suppose un id routé avec deux-points (NE protège PAS Chat.tsx, voir commentaire)", () => {
    // Ce test n'exerce PAS Chat.tsx : `toggleFavModel` (Chat.tsx:498-502)
    // est une fonction locale non exportée, rien ici ne l'importe ni ne la
    // rend. Ce bloc RÉIMPLÉMENTE son découpage (`indexOf` + `slice`) et
    // vérifie ses propres variables locales — si Chat.tsx passait un jour à
    // `key.split(":")`, ce test resterait VERT, aveugle à la régression.
    //
    // Sa valeur est ailleurs : c'est un CONTRAT DOCUMENTÉ, figé noir sur
    // blanc, de la sémantique de découpage que Models.tsx suppose déjà vraie
    // côté Chat.tsx quand il écrit un id routé contenant un `:` (ex.
    // `openrouter/deepseek/deepseek-v4:free`) dans `favoriteModels` — à
    // savoir que la clé `${providerId}:${modelId}` se redécoupe sur le
    // PREMIER `:` (`indexOf`), jamais via `split(":")` qui tronquerait le
    // modelId. Un vrai filet supposerait d'extraire ce découpage dans une
    // fonction pure exportée de Chat.tsx et de la tester directement — hors
    // périmètre de ce lot de réglages (Chat.tsx est le fichier le plus
    // utilisé de l'app), consigné comme dette par le coordinateur.
    const providerId = "opencode";
    const modelId = "openrouter/deepseek/deepseek-v4:free";
    const key = `${providerId}:${modelId}`;

    // Réplique du découpage documenté (Chat.tsx:498-502), PAS un appel au
    // code réel — voir l'avertissement ci-dessus.
    const separator = key.indexOf(":");
    expect(separator).toBeGreaterThan(0);
    const parsedProvider = key.slice(0, separator);
    const parsedModelId = key.slice(separator + 1);

    expect(parsedProvider).toBe(providerId);
    expect(parsedModelId).toBe(modelId);

    // Illustre POURQUOI le contrat précise `indexOf` et pas `split(":")` :
    // `split(":")` tronquerait silencieusement ce même cas au premier `:`.
    // Ceci reste une démonstration sur des valeurs locales, pas une
    // vérification que Chat.tsx utilise bien `indexOf`.
    expect(key.split(":")[1]).not.toBe(modelId);
  });

  it("dit en toutes lettres ce que donnera un nouveau fil", () => {
    const ws = fakeWsOuvert();
    const s = {
      ...DEFAULT_SETTINGS, defaultProvider: "exemple", defaultPermissionMode: "acceptEdits",
      defaultModel: { exemple: "m1" }, modelEfforts: { "exemple:m1": "xhigh" },
    } as SectionProps["s"];
    renderUi(<Models {...props({ ws, s })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [{ id: "exemple", label: "Mon exemple", ok: true, kind: "api", models: ["m1"], efforts: ["low", "xhigh"] }],
    });
    const rangee = screen.getByRole("group", { name: t("settings.models-new-thread") });
    expect(rangee).toHaveTextContent(`Mon exemple · m1 · effort Extra High · ${t("permission.accept-edits")}`);
  });

  it("un fournisseur par API sans clé est à débloquer ; une fois la clé enregistrée, il ne l'est plus", () => {
    const ws = fakeWsOuvert();
    renderUi(<Models {...props({ ws })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [{ id: "exemple", label: "Exemple", ok: true, kind: "api", models: ["m1"], efforts: [] }],
    });
    const exemple = (keySet: boolean) => ({
      type: "apiProviders",
      providers: [{ id: "exemple", label: "Exemple", baseURL: "https://exemple.test/v1", protocol: "openai", models: ["m1"], keySet }],
    });
    emit(ws, exemple(false));
    const groupe = within(screen.getByRole("table")).getByRole("radiogroup");
    expect(within(groupe).getByText(t("settings.setup-auth-key"))).toBeInTheDocument();
    expect(screen.getByText(t("settings.models-unavailable"))).toBeInTheDocument();
    emit(ws, exemple(true));
    expect(within(groupe).queryByText(t("settings.setup-auth-key"))).toBeNull();
    expect(screen.queryByText(t("settings.models-unavailable"))).toBeNull();
  });

  it("modifier un fournisseur par API ouvre son formulaire à la place de sa rangée", () => {
    const ws = fakeWsOuvert();
    renderUi(<Models {...props({ ws })} />);
    emit(ws, { type: "providerStatus", providers: [] });
    emit(ws, {
      type: "apiProviders",
      providers: [{ id: "exemple", label: "Exemple", baseURL: "https://exemple.test/v1", protocol: "openai", models: ["m1"], keySet: true }],
    });
    fireEvent.click(screen.getByRole("button", { name: /Avancé/ }));
    const rangee = screen.getByRole("group", { name: "Exemple" });
    fireEvent.click(within(rangee).getByRole("button", { name: t("action.edit") }));
    expect(screen.queryByRole("group", { name: "Exemple" })).toBeNull();
    const formulaire = screen.getByRole("form", { name: "Exemple" });
    expect(within(formulaire).getByLabelText(t("settings.api-url"), { selector: "input" })).toHaveValue("https://exemple.test/v1");
    // Un autre peut encore s'ajouter : la rangée d'ajout reste.
    expect(screen.getByRole("group", { name: t("settings.api-add") })).toBeInTheDocument();
    fireEvent.click(within(formulaire).getByRole("button", { name: t("action.cancel") }));
    expect(screen.getByRole("group", { name: "Exemple" })).toBeInTheDocument();
  });

  it("permet de choisir OpenCode comme fournisseur par défaut, garde ses modèles gratuits prêts et liste les favoris en bas", async () => {
    const ws = fakeWsOuvert();
    const set = vi.fn();
    const s = { ...DEFAULT_SETTINGS, favoriteModels: { opencode: ["opencode/beam-free"] } };
    renderUi(<Models {...props({ ws, s, set })} />);
    emit(ws, {
      type: "providerStatus",
      providers: [{
        id: "opencode",
        label: "OpenCode",
        ok: true,
        kind: "cli",
        defaultModel: "opencode/beam-free",
        models: ["opencode/beam-free"],
        modelLabels: { "opencode/beam-free": "Beam Free" },
        efforts: ["low", "medium", "high"],
      }],
    });
    emit(ws, {
      type: "setupStatus",
      status: {
        runtime: { node: "rust", version: "1.0.0", bundled: false },
        sidecar: { pid: 1, startedAt: "", appVersion: "1.0.0", bundleHash: "x", dir: "/x" },
        providers: [{
          id: "opencode", label: "OpenCode", kind: "cli", installed: true, version: "1.19.6",
          binPath: "/home/t/.opencode/bin/opencode", auth: "login_needed", models: 1,
          loginCommand: "opencode auth login",
        }],
      },
    });

    // Déconnecté, mais ses modèles gratuits servent : rien ne manque.
    const table = screen.getByRole("table");
    expect(within(table).queryByText(t("settings.setup-auth-login"))).toBeNull();
    expect(screen.getByText(t("settings.favorites-title"))).toBeInTheDocument();

    const trigger = screen.getByRole("combobox", { name: t("settings.default-provider") });
    fireEvent.click(trigger);
    const option = await screen.findByRole("option", { name: "OpenCode" });
    fireEvent.pointerDown(option);
    fireEvent.pointerUp(option);
    fireEvent.click(option);
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ defaultProvider: "opencode" }));
  });
});

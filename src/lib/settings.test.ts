import { beforeEach, describe, expect, it } from "vitest";
import { bootPromotions, DEFAULT_SETTINGS, loadSettings, migrateRetired, saveSettings, withBootPromotions } from "./settings";

beforeEach(() => localStorage.clear());

describe("settings defaults", () => {
  it("donne Sonnet 5.6 en high à un profil neuf pour Claude", () => {
    expect(DEFAULT_SETTINGS.defaultModel.claude).toBe("claude-sonnet-5-6");
    expect(DEFAULT_SETTINGS.defaultEffort.claude).toBe("high");
    expect(loadSettings()).toMatchObject({
      defaultModel: { claude: "claude-sonnet-5-6" },
      defaultEffort: { claude: "high" },
    });
  });

  it("ne promeut aucun modèle Claude sur un stockage vide : le miroir disque fait foi", () => {
    // Webview vierge (mise à jour, reset WebKit) d'un profil existant : une
    // promotion ici écraserait, au boot, le modèle choisi relu du disque.
    loadSettings();
    expect(bootPromotions().defaultModel).toBeUndefined();
    expect(withBootPromotions({ defaultModel: { claude: "claude-opus-5-6[1m]", codex: "gpt-5.6-terra" } }).defaultModel)
      .toEqual({ claude: "claude-opus-5-6[1m]", codex: "gpt-5.6-terra" });
  });

  it("laisse à un profil existant son modèle et son effort enregistrés", () => {
    localStorage.setItem("atelier-studio.settings", JSON.stringify({
      defaultModel: { claude: "claude-opus-5-6[1m]", codex: "gpt-5.6-sol" },
      defaultEffort: { claude: "xhigh", codex: "medium" },
    }));
    expect(loadSettings()).toMatchObject({
      defaultModel: { claude: "claude-opus-5-6[1m]" },
      defaultEffort: { claude: "xhigh" },
    });
    expect(bootPromotions().defaultModel).toBeUndefined();
  });

  it("utilise GPT-5.6 Sol medium par défaut pour Codex", () => {
    expect(DEFAULT_SETTINGS.defaultModel.codex).toBe("gpt-5.6-sol");
    expect(DEFAULT_SETTINGS.defaultEffort.codex).toBe("medium");
  });

  it("migre l'ancien défaut GPT-5.5 sans écraser un autre choix explicite", () => {
    localStorage.setItem("atelier-studio.settings", JSON.stringify({
      defaultModel: { codex: "gpt-5.5" },
    }));
    expect(loadSettings().defaultModel.codex).toBe("gpt-5.6-sol");

    localStorage.setItem("atelier-studio.settings", JSON.stringify({
      defaultModel: { codex: "gpt-5.6-terra" },
    }));
    expect(loadSettings().defaultModel.codex).toBe("gpt-5.6-terra");
  });

  it("applique la migration Claude une seule fois", () => {
    localStorage.setItem("atelier-studio.settings", JSON.stringify({
      defaultModel: { claude: "claude-sonnet-5[1m]" },
      defaultEffort: { claude: "high" },
    }));
    expect(loadSettings()).toMatchObject({
      defaultModel: { claude: "claude-opus-5-6[1m]" },
      defaultEffort: { claude: "high" },
    });

    localStorage.setItem("atelier-studio.settings", JSON.stringify({
      defaultModel: { claude: "claude-fable-5-2[1m]" },
      defaultEffort: { claude: "medium" },
    }));
    expect(loadSettings()).toMatchObject({
      defaultModel: { claude: "claude-fable-5-2[1m]" },
      defaultEffort: { claude: "medium" },
    });
  });

  it("promeut l'ancien défaut Opus 5 · 1M vers Opus 5.6 · 1M, une seule fois, et l'écrit", () => {
    localStorage.setItem("atelier-studio.defaults.claude-opus-5-1m", "1");
    localStorage.setItem("atelier-studio.settings", JSON.stringify({
      defaultModel: { claude: "claude-opus-5[1m]", codex: "gpt-5.6-terra" },
    }));
    const promu = loadSettings();
    expect(promu.defaultModel).toMatchObject({ claude: "claude-opus-5-6[1m]", codex: "gpt-5.6-terra" });
    expect(bootPromotions().defaultModel?.claude).toBe("claude-opus-5-6[1m]");
    // Écrit tout de suite : le démarrage suivant relit la nouvelle valeur.
    expect(JSON.parse(localStorage.getItem("atelier-studio.settings") ?? "{}").defaultModel.claude)
      .toBe("claude-opus-5-6[1m]");
    // Rejoué jamais : un retour explicite à un autre modèle est respecté.
    localStorage.setItem("atelier-studio.settings", JSON.stringify({
      defaultModel: { claude: "claude-sonnet-5-6[1m]" },
    }));
    expect(loadSettings().defaultModel.claude).toBe("claude-sonnet-5-6[1m]");
  });

  it("garde un autre modèle Claude choisi explicitement", () => {
    localStorage.setItem("atelier-studio.defaults.claude-opus-5-1m", "1");
    localStorage.setItem("atelier-studio.settings", JSON.stringify({
      defaultModel: { claude: "claude-fable-5-2[1m]" },
    }));
    expect(loadSettings().defaultModel.claude).toBe("claude-fable-5-2[1m]");
  });

  it("migre les modèles Claude retirés vers leur remplaçant, favoris et efforts compris", () => {
    localStorage.setItem("atelier-studio.defaults.claude-opus-5-1m", "1");
    localStorage.setItem("atelier-studio.settings", JSON.stringify({
      defaultModel: { claude: "claude-opus-4-8[1m]", codex: "gpt-5.6-terra" },
      favoriteModels: {
        claude: ["claude-fable-5-1", "claude-fable-5", "claude-haiku-4-5-20251001"],
        codex: ["gpt-5.5"],
      },
      modelEfforts: { "claude:claude-sonnet-5": "low", "claude:claude-opus-5": "max", "claude:claude-opus-5-6": "high" },
      autoReview: { ...DEFAULT_SETTINGS.autoReview, provider: "claude", model: "claude-opus-4-8" },
      consignesAssist: { provider: "claude", model: "claude-haiku-4-5-20251001" },
      phraseAssist: { provider: "claude", model: "claude-opus-4-8" },
    }));
    const s = loadSettings();
    expect(s.defaultModel).toEqual({ claude: "claude-opus-5-6[1m]", codex: "gpt-5.6-terra" });
    // Fable 5 et Fable 5.1 fusionnent en une seule étoile Fable 5.2 ; Codex intact.
    expect(s.favoriteModels).toEqual({ claude: ["claude-fable-5-2", "claude-haiku-5-5"], codex: ["gpt-5.5"] });
    // L'effort déjà choisi pour le remplaçant prime.
    expect(s.modelEfforts).toEqual({ "claude:claude-sonnet-5-6": "low", "claude:claude-opus-5-6": "high" });
    expect(s.autoReview.model).toBe("claude-opus-5-6");
    expect(s.consignesAssist.model).toBe("claude-haiku-5-5");
    expect(s.phraseAssist.model).toBe("claude-opus-5-6");
    // Le miroir disque (antérieur) repasse par la même migration.
    expect(migrateRetired({ favoriteModels: { claude: ["claude-sonnet-5"] } }))
      .toEqual({ favoriteModels: { claude: ["claude-sonnet-5-6"] } });
    expect(migrateRetired({ defaultModel: { claude: "claude-opus-5-5[1m]" }, favoriteModels: { claude: ["claude-sonnet-5-5"] } }))
      .toEqual({ defaultModel: { claude: "claude-opus-5-6[1m]" }, favoriteModels: { claude: ["claude-sonnet-5-6"] } });
    const intact = { defaultModel: { claude: "claude-fable-5-2" } };
    expect(migrateRetired(intact)).toBe(intact);
  });

  it("rend au choix d'origine ce qui était confié à un agent retiré d'Atelier", () => {
    const review = { enabled: true, trigger: "always" as const, autofix: true };
    localStorage.setItem("atelier-studio.settings", JSON.stringify({
      defaultProvider: "grok",
      autoReview: { ...review, provider: "grok", model: "grok-4.6", effort: "max" },
      consignesAssist: { provider: "grok", model: "grok-4.6" },
    }));
    const { provider, model, effort } = DEFAULT_SETTINGS.autoReview;
    expect(loadSettings()).toMatchObject({
      defaultProvider: DEFAULT_SETTINGS.defaultProvider,
      autoReview: { ...review, provider, model, effort },
      consignesAssist: DEFAULT_SETTINGS.consignesAssist,
    });
    // le miroir disque les ramènerait : il passe par la même règle
    expect(migrateRetired({ defaultProvider: "grok" })).toEqual({ defaultProvider: DEFAULT_SETTINGS.defaultProvider });
    const kept = { defaultProvider: "opencode", autoReview: { ...review, provider: "mon-modele", model: "m-1", effort: "" } };
    expect(migrateRetired(kept)).toBe(kept);
  });

  it("revient au panneau Chat à chaque démarrage", () => {
    localStorage.setItem("atelier-studio.settings", JSON.stringify({
      activeView: "highlights",
    }));
    expect(loadSettings().activeView).toBe("chats");
  });

  it("replie les surfaces secondaires du rail par défaut et persiste le dépliage", () => {
    expect(loadSettings().railMoreOpen).toBe(false);
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ railMoreOpen: true }));
    expect(loadSettings().railMoreOpen).toBe(true);
  });

  it("promeut l'ancien défaut de taille du chat (15) vers 13.5", () => {
    // profil créé avant le 2026-08-13 : il porte l'ancien défaut hérité
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ chatFontSize: 15 }));
    expect(loadSettings().chatFontSize).toBe(13.5);
  });

  it("ne touche pas une taille de chat choisie explicitement", () => {
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ chatFontSize: 17 }));
    expect(loadSettings().chatFontSize).toBe(17);
  });

  it("ne rejoue pas la promotion : un retour à 15 après coup est un choix", () => {
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ chatFontSize: 15 }));
    expect(loadSettings().chatFontSize).toBe(13.5);
    // l'utilisateur remet 15 délibérément — le prochain démarrage doit le garder
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ chatFontSize: 15 }));
    expect(loadSettings().chatFontSize).toBe(15);
  });

  it("marque aussi les promotions sans effet, pour ne pas les réexaminer", () => {
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ chatFontSize: 17 }));
    loadSettings();
    expect(JSON.parse(localStorage.getItem("atelier-studio.defaults.applied") ?? "[]"))
      .toContain("2026-08-13.chat-font-13_5");
  });

  it("un profil neuf reçoit acceptEdits par défaut (fin du bypassPermissions d'usine)", () => {
    expect(DEFAULT_SETTINGS.defaultPermissionMode).toBe("acceptEdits");
    expect(loadSettings().defaultPermissionMode).toBe("acceptEdits");
  });

  it("promeut l'ancien défaut bypassPermissions vers acceptEdits", () => {
    // profil créé avant ce plan : il porte l'ancien défaut hérité, jamais choisi
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ defaultPermissionMode: "bypassPermissions" }));
    expect(loadSettings().defaultPermissionMode).toBe("acceptEdits");
  });

  it("ne rejoue pas la promotion : un retour explicite à bypassPermissions après coup est un choix", () => {
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ defaultPermissionMode: "bypassPermissions" }));
    expect(loadSettings().defaultPermissionMode).toBe("acceptEdits");
    // l'utilisateur remet bypassPermissions délibérément — le prochain démarrage doit le garder
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ defaultPermissionMode: "bypassPermissions" }));
    expect(loadSettings().defaultPermissionMode).toBe("bypassPermissions");
  });

  it("ne touche pas un mode de permission déjà personnalisé", () => {
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ defaultPermissionMode: "plan" }));
    expect(loadSettings().defaultPermissionMode).toBe("plan");
  });

  it("migre les anciens favoris de modèles vers les réglages par provider", () => {
    localStorage.setItem("atelier-studio.favModels", JSON.stringify([
      "opencode:opencode/glm-5.2",
      "opencode:openrouter/north-mini-code:free",
      "codex:gpt-5.6-sol",
    ]));
    expect(loadSettings().favoriteModels).toEqual({
      opencode: ["opencode/glm-5.2", "openrouter/north-mini-code:free"],
      codex: ["gpt-5.6-sol"],
    });
  });

  it("expose les préférences d'affichage du travail avec leurs défauts", () => {
    localStorage.clear();
    const s = loadSettings();
    expect(s.thinkingCollapsed).toBe(true); // repliée par défaut (2026-08-21)
    expect(s.transcriptView).toBe("normal"); // vue de la transcription (2026-08-21)
    expect(s.displayTimestamps).toBe(false);
    saveSettings({ ...s, thinkingCollapsed: false, displayTimestamps: true });
    const again = loadSettings();
    expect(again.thinkingCollapsed).toBe(false);
    expect(again.displayTimestamps).toBe(true);
  });
});

describe("promotion de défaut : la valeur doit SURVIVRE au redémarrage", () => {
  it("promeut thinkingCollapsed puis le conserve au chargement suivant", () => {
    localStorage.clear();
    // Profil de Thierry : le réglage est né avec `false` et a été persisté
    // (changer de modèle réécrit tout l'objet).
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ thinkingCollapsed: false }));

    // 1er démarrage après la mise à jour : la promotion s'applique.
    expect(loadSettings().thinkingCollapsed).toBe(true);

    // 2e démarrage, SANS enregistrement entre les deux (l'app peut redémarrer
    // sans qu'aucun réglage n'ait été touché) : la valeur doit tenir.
    expect(loadSettings().thinkingCollapsed).toBe(true);
  });
});

describe("bootPromotions : les clés promues survivent au miroir disque", () => {
  it("expose les clés promues de ce chargement pour que le merge du boot les fasse gagner", () => {
    localStorage.clear();
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ thinkingCollapsed: false }));
    expect(loadSettings().thinkingCollapsed).toBe(true);
    // Le handler settingsFile fusionne `{...current, ...diskSettings,
    // ...bootPromotions()}` : la promotion doit y être exposée.
    expect(bootPromotions()).toMatchObject({ thinkingCollapsed: true });
    // Simulation du merge avec un miroir disque antérieur à la promotion :
    const disk = { thinkingCollapsed: false };
    expect({ ...loadSettings(), ...disk, ...bootPromotions() }.thinkingCollapsed).toBe(true);
  });
});

describe("recette .prov.json : éteinte tant qu'elle n'a pas été essayée (audit 2026-10-18)", () => {
  it("un profil neuf démarre éteint", () => {
    expect(DEFAULT_SETTINGS.recipes).toBe(false);
    expect(loadSettings().recipes).toBe(false);
  });

  it("un true hérité du 2026-10-18 est éteint une fois, écrit, et survit au miroir disque", () => {
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ recipes: true, chatFontSize: 13.5 }));
    expect(loadSettings().recipes).toBe(false);
    expect(JSON.parse(localStorage.getItem("atelier-studio.settings") ?? "{}").recipes).toBe(false);
    expect(bootPromotions()).toMatchObject({ recipes: false });
    // Le miroir disque settings.json, antérieur, disait encore true.
    expect({ ...loadSettings(), ...{ recipes: true }, ...bootPromotions() }.recipes).toBe(false);
  });

  it("une clé absente du stockage local ne laisse pas le miroir disque rallumer la recette", () => {
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ chatFontSize: 13.5 }));
    expect(loadSettings().recipes).toBe(false);
    expect(bootPromotions()).toMatchObject({ recipes: false });
  });

  it("un false explicite reste, et une remise en marche après la promotion est respectée", () => {
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ recipes: false }));
    expect(loadSettings().recipes).toBe(false);
    saveSettings({ ...loadSettings(), recipes: true });
    expect(loadSettings().recipes).toBe(true);
  });
});

describe("rappel des souvenirs : éteint tant qu'il n'a pas été essayé (audit 2026-10-18)", () => {
  it("un profil neuf démarre éteint, extraction comprise", () => {
    expect(DEFAULT_SETTINGS.memoire).toEqual({ injection: false, extraction: false });
    expect(loadSettings().memoire).toEqual({ injection: false, extraction: false });
  });

  it("un true hérité est éteint une fois, sans toucher l'extraction, et survit au miroir disque", () => {
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ memoire: { injection: true, extraction: true } }));
    expect(loadSettings().memoire).toEqual({ injection: false, extraction: true });
    expect(JSON.parse(localStorage.getItem("atelier-studio.settings") ?? "{}").memoire)
      .toEqual({ injection: false, extraction: true });
    const disk = { memoire: { injection: true, extraction: true } };
    expect({ ...loadSettings(), ...disk, ...bootPromotions() }.memoire)
      .toEqual({ injection: false, extraction: true });
  });

  it("un false explicite reste, et une remise en marche après la promotion est respectée", () => {
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ memoire: { injection: false, extraction: false } }));
    expect(loadSettings().memoire.injection).toBe(false);
    saveSettings({ ...loadSettings(), memoire: { injection: true, extraction: false } });
    expect(loadSettings().memoire.injection).toBe(true);
  });
});

describe("webview vierge : les promotions du 2026-10-18 ne recoupent pas un choix du miroir disque", () => {
  it("stockage local vide : la recette et le rappel rallumés sur disque restent allumés, extraction comprise", () => {
    // Webview vierge : le marqueur de migration a disparu avec le stockage.
    // Le miroir disque porte des choix faits APRÈS la promotion.
    const settings = loadSettings();
    expect(settings.recipes).toBe(false);
    expect(bootPromotions()).not.toHaveProperty("recipes");
    expect(bootPromotions()).not.toHaveProperty("memoire");
    const disk = { recipes: true, memoire: { injection: true, extraction: true } };
    // Fusion du boot d'App.tsx, chemin hasLocal=false.
    const merged = withBootPromotions({ ...DEFAULT_SETTINGS, ...disk });
    expect(merged.recipes).toBe(true);
    expect(merged.memoire).toEqual({ injection: true, extraction: true });
  });

  it("la promotion du rappel ne touche que l'injection, même si le stockage local n'avait pas memoire", () => {
    localStorage.setItem("atelier-studio.settings", JSON.stringify({ chatFontSize: 13.5 }));
    loadSettings();
    // Chemin hasLocal=true : le miroir disque, antérieur, portait l'extraction.
    const disk = { memoire: { injection: true, extraction: true } };
    const merged = withBootPromotions({ ...loadSettings(), ...disk });
    expect(merged.memoire).toEqual({ injection: false, extraction: true });
  });
});

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentEvent } from "../../lib/ws";
import type { PluginCatalogEntry } from "../../lib/plugins";
import { cleanup, screen } from "@testing-library/react";
import { renderUi } from "../../test/render";
import { setLanguage, t } from "../../lib/i18n";
import { outputTail } from "./toolLive";
import { ToolVerdictsContext, toolOutcome } from "./toolVerdicts";
import {
  activeToolLabel,
  activitySegments,
  activityIconForAction,
  distinctToolActions,
  draftingLabel,
  imagePathsForActions,
  isSummarizableTool,
  stripAnsi,
  summarizeActivity,
  tickerRows,
  ToolOutputLine,
  toolCategory,
  toolInputView,
  turnProgressSignature,
  truncateToolOutput,
} from "./toolPresentation";
import { fileKind, fileTint } from "../../lib/fileKind";

type ToolAction = Extract<AgentEvent, { kind: "tool" | "tool_update" }>;

function tool(id: string, name: string, detail: string, over: Partial<Extract<AgentEvent, { kind: "tool_update" }>> = {}): ToolAction {
  return {
    kind: "tool_update",
    id,
    name,
    detail,
    input: over.input ?? { command: detail },
    output: over.output ?? "",
    status: over.status ?? "completed",
    source: over.source ?? "codex",
    ...over,
  };
}

beforeEach(() => setLanguage("en"));

describe("Codex-style activity presentation", () => {
  it("orders exploration before commands and uses the first exploration item as icon", () => {
    const readFirst = summarizeActivity([
      tool("cmd", "Bash", "npm test"),
      tool("read", "Bash", "cat src/App.tsx"),
    ]);
    expect(readFirst.label).toBe("Read App.tsx, ran a command");
    expect(readFirst.icon?.cat).toBe("read");

    const searchFirst = summarizeActivity([
      tool("search", "Bash", "rg -n activity src"),
      tool("read", "Bash", "cat src/App.tsx"),
      tool("cmd", "Bash", "npm test"),
    ]);
    expect(searchFirst.label).toBe("Read 2 files, ran a command");
    expect(searchFirst.icon?.cat).toBe("search");
  });

  it("deduplicates streaming updates by item id and keeps the final state", () => {
    const actions = [
      tool("same", "Bash", "npm test", { status: "inProgress" }),
      tool("same", "Bash", "npm test", { status: "interrupted" }),
    ];
    expect(distinctToolActions(actions)).toHaveLength(1);
    const summary = summarizeActivity(actions);
    expect(summary.actionCount).toBe(1);
    expect(summary.label).toBe("Ran a command");
    expect(summary.icon?.cat).toBe("interrupted");
  });

  it("normalizes provider-specific names into the same typed activities", () => {
    expect(toolCategory("Read", "src/App.tsx")).toBe("read");
    expect(toolCategory("Bash", "rg -n chat src")).toBe("search");
    expect(toolCategory("Bash", "/bin/zsh -lc \"sed -n '1,80p' src/components/chat/PromptInput.tsx\"")).toBe("read");
    expect(toolCategory("list_dir", "src")).toBe("list");
    expect(toolCategory("apply_patch", "App.tsx")).toBe("edit");
    expect(toolCategory("view_image", "/tmp/a.png")).toBe("image");
    expect(toolCategory("image /tmp/legacy.png")).toBe("image");
    expect(toolCategory("agent:spawn", "reviewer")).toBe("agent");
    expect(toolCategory("Task", "Relire le chapitre")).toBe("agent");
    for (const liste of ["TodoWrite", "TaskCreate", "TaskUpdate"]) expect(toolCategory(liste)).toBe("todo");
    expect(isSummarizableTool({ kind: "tool", name: "__compacted" })).toBe(true);
  });

  // Nommage de cible façon Hermes (run-summary.ts, MIT) : une catégorie qui ne
  // tient qu'un seul élément nomme sa cible ; plusieurs = un compte ; une
  // commande seule reste comptée (elle n'a d'intérêt nominatif qu'en direct).
  it("nomme la cible d'un singleton, compte les groupes, sauf les commandes", () => {
    const single = summarizeActivity([
      tool("edit", "apply_patch", "src/config.rs", { input: { path: "src/config.rs" } }),
    ]);
    expect(single.label).toBe("Edited config.rs");

    const counted = summarizeActivity([
      tool("r1", "Read", "src/a.ts", { input: { path: "src/a.ts" } }),
      tool("r2", "Read", "src/b.ts", { input: { path: "src/b.ts" } }),
      tool("c1", "Bash", "npm test"),
      tool("c2", "Bash", "npm run build"),
      tool("c3", "Bash", "git status"),
    ]);
    expect(counted.label).toBe("Read 2 files, ran 3 commands");

    const lonelyCommand = summarizeActivity([tool("cmd", "Bash", "npm test")]);
    expect(lonelyCommand.label).toBe("Ran a command");
  });

  it("nomme la cible en français aussi", () => {
    setLanguage("fr");
    const single = summarizeActivity([
      tool("edit", "apply_patch", "src/config.rs", { input: { path: "src/config.rs" } }),
    ]);
    expect(single.label).toBe("config.rs modifié");
    const counted = summarizeActivity([
      tool("r1", "Read", "src/a.ts", { input: { path: "src/a.ts" } }),
      tool("r2", "Read", "src/b.ts", { input: { path: "src/b.ts" } }),
    ]);
    expect(counted.label).toBe("2 fichiers consultés");
    setLanguage("en");
  });

  it("un fichier en cours de lecture se nomme par son nom, comme une fois lu", () => {
    setLanguage("fr");
    const path = "/u/projet/scripts/trace.py";
    expect(activeToolLabel(tool("r1", "Read", `…${path}`, { status: "inProgress", input: { file_path: path } }))).toBe("Lit trace.py");
    setLanguage("en");
  });

  it("un fichier modifié n'est pas redit « consulté »", () => {
    setLanguage("fr");
    const read = (id: string, path: string) => tool(id, "Read", path, { input: { path } });
    const edit = tool("e1", "apply_patch", "scripts/trace.py", { input: { path: "scripts/trace.py" } });
    expect(summarizeActivity([read("r1", "/p/scripts/trace.py"), edit]).label).toBe("trace.py modifié");
    // un AUTRE fichier lu reste dit
    expect(summarizeActivity([read("r1", "/p/data/albedo.csv"), edit]).label).toBe("trace.py modifié, albedo.csv consulté");
    setLanguage("en");
  });

  // Variante A « rangées calmes » (2026-11-14) : un groupe se résume en
  // comptes par catégorie, sans verbe, dans l'ordre sémantique du bilan.
  it("donne aussi un bilan court, des comptes par catégorie", () => {
    setLanguage("fr");
    const mixed = summarizeActivity([
      tool("c1", "Bash", "npm test", { input: { command: "npm test" } }),
      tool("r1", "Read", "src/a.ts", { input: { path: "src/a.ts" } }),
      tool("r2", "Read", "src/b.ts", { input: { path: "src/b.ts" } }),
      tool("r3", "Read", "src/c.ts", { input: { path: "src/c.ts" } }),
      tool("m1", "mcp__atelier__atelier_docx", "TP2/copie.docx", { source: "mcp" }),
      tool("m2", "mcp__atelier__atelier_docx", "TP2/autre.docx", { source: "mcp" }),
    ]);
    expect(mixed.shortLabel).toBe("2 intégrations, 3 lectures, 1 commande");
    expect(mixed.parts.map((part) => part.kind)).toEqual(["integrations", "exploration", "commands"]);
    setLanguage("en");
    expect(summarizeActivity([
      tool("e1", "apply_patch", "src/a.rs", { input: { path: "src/a.rs" } }),
      tool("e2", "apply_patch", "src/b.rs", { input: { path: "src/b.rs" } }),
    ]).shortLabel).toBe("2 edits");
  });

  // Lot 3 (TRANS-04) puis variante C (2026-11-13) : un seul jeu de glyphes,
  // pas de logos de marque — une forme par type, teinte sourde pour cinq.
  it("classe les types de fichier, une forme par type", () => {
    expect(fileKind("tex")).toBe("tex");
    expect(fileKind("json")).toBe("json");
    expect(fileKind("nc")).toBe("data");
    expect(fileKind("rapport.docx")).toBe("word");
    expect(fileKind("notes.md")).toBe("note");
    expect(fileKind("pdf")).toBe("pdf");
    expect(fileKind("analyse.py")).toBe("code");
    expect(fileKind("inconnu-xyz")).toBe("file");
    expect(fileTint(fileKind("article.pdf"))).toBe("pdf");
    expect(fileTint(fileKind("references.bib"))).toBe("tex");
    expect(fileTint(fileKind("notes.md"))).toBeUndefined();
  });

  it("ne garde d'une sortie en direct que ses trois dernières lignes pleines", () => {
    expect(outputTail("a\n\nb\nc\nd\n")).toEqual(["b", "c", "d"]);
  });

  // Étapes de raisonnement (façon Codex desktop) : les titres **gras** du
  // résumé arrivent en actions `__thinking-step` (émises par codex_parse.rs).
  // Elles vivent dans le TICKER comme lignes d'étape — mais jamais dans le
  // résumé replié : après le tour, le bloc Réflexion porte déjà ce contenu,
  // le résumer une seconde fois serait du bruit.
  it("une étape de raisonnement tique dans le ticker, hors du résumé", () => {
    const step: ToolAction = {
      kind: "tool",
      name: "__thinking-step",
      detail: "Identifie le fournisseur le plus rapide",
      ts: 1,
    } as ToolAction;
    expect(isSummarizableTool(step)).toBe(true);
    expect(toolCategory("__thinking-step")).toBe("thinking");
    const rows = tickerRows([step, tool("cmd-1", "Bash", "echo ok", { status: "inProgress" })]);
    expect(rows).toHaveLength(2);
    expect(rows[0].label).toBe("Identifie le fournisseur le plus rapide");
    // le résumé du groupe TERMINÉ ignore les étapes : seules les vraies
    // actions comptent
    const summary = summarizeActivity([step, tool("cmd-1", "Bash", "echo ok")]);
    expect(summary.label.toLowerCase()).not.toContain("identifie");
    expect(summary.parts.map((part) => part.kind)).not.toContain("thinking");
  });

  it("le ticker garde une clé stable par appel, sans fenêtre glissante", () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      tool(`cmd-${i}`, "Bash", `echo ${i}`, { status: i === 19 ? "inProgress" : "completed" }));
    const rows = tickerRows(many);
    expect(rows).toHaveLength(20);
    expect(rows[rows.length - 1].key).toBe("tick:cmd-19");
    // La même action re-signalée (update de statut) garde sa ligne.
    const updated = tickerRows([...many, tool("cmd-19", "Bash", "echo 19", { status: "completed" })]);
    expect(updated[updated.length - 1].key).toBe("tick:cmd-19");
    expect(updated).toHaveLength(20);
  });

  it("la signature de progrès bouge quand un outil se termine, pas au re-render", () => {
    const running = [tool("cmd", "Bash", "npm test", { status: "inProgress" })];
    const settled = [tool("cmd", "Bash", "npm test", { status: "completed" })];
    expect(turnProgressSignature(running, 0)).toBe(turnProgressSignature([...running], 0));
    expect(turnProgressSignature(running, 0)).not.toBe(turnProgressSignature(settled, 0));
    expect(turnProgressSignature(settled, 0)).not.toBe(turnProgressSignature(settled, 42));
    expect(turnProgressSignature(settled, 0)).not.toBe(
      turnProgressSignature([...settled, tool("next", "Read", "src/a.ts")], 0));
    // F1 : la longueur de la réponse en streaming fait aussi partie de la
    // signature — sinon le minuteur d'attente ignore un texte qui grossit.
    expect(turnProgressSignature(settled, 0, 0)).toBe(turnProgressSignature(settled, 0));
    expect(turnProgressSignature(settled, 0, 0)).not.toBe(turnProgressSignature(settled, 0, 12));
  });

  it("segmente le bilan cumulatif et éclaire la catégorie la plus récente", () => {
    const segments = activitySegments([
      tool("r1", "Read", "src/a.ts", { input: { path: "src/a.ts" } }),
      tool("r2", "Read", "src/b.ts", { input: { path: "src/b.ts" } }),
      tool("c1", "Bash", "npm test"),
    ]);
    expect(segments.map((s) => s.text)).toEqual(["read 2 files", "ran a command"]);
    expect(segments.map((s) => s.live)).toEqual([false, true]);
    expect(activitySegments([])).toEqual([]);
  });

  it("extracts image paths from the structured and legacy Codex formats", () => {
    const structured = tool("image", "view_image", "", {
      input: { paths: ["/tmp/a.png", "/tmp/b.jpg"] },
    });
    expect(imagePathsForActions([structured, { kind: "tool", name: "image /tmp/legacy.png" }])).toEqual([
      "/tmp/a.png",
      "/tmp/b.jpg",
      "/tmp/legacy.png",
    ]);
    // Une LECTURE porte aussi un input.path — ce n'est pas une image à
    // prévisualiser (régression vécue : Read methods_en.tex → vignette cassée).
    expect(imagePathsForActions([
      tool("read", "read", "", { input: { path: "/repo/manuscrit/methods_en.tex", limit: 30 } }),
    ])).toEqual([]);
  });

  it("extrait l’artefact d’une génération Codex sans attendre un markdown final", () => {
    const generated = tool("image-1", "image_generation", "Scientific map", {
      status: "completed",
      source: "codex",
      output: "/tmp/map.png",
      input: { revisedPrompt: "Scientific map", paths: ["/tmp/map.png"] },
    });
    expect(imagePathsForActions([generated])).toEqual(["/tmp/map.png"]);
    // Un message d’erreur porté par output ne doit jamais être interprété
    // comme un chemin local à ouvrir dans le WebView.
    const missing = tool("image-2", "image_generation", "Scientific map", {
      status: "failed",
      source: "codex",
      output: "Image générée introuvable : Codex n’a renvoyé aucun fichier.",
      input: { error: "Image générée introuvable : Codex n’a renvoyé aucun fichier." },
    });
    expect(imagePathsForActions([missing])).toEqual([]);
  });

  it("écarte les URL temporaires qui ne survivent pas au rechargement", () => {
    const generated = tool("image-urls", "image_generation", "Scientific map", {
      output: "blob:image-1",
      input: {
        paths: ["file:///tmp/from-url.png", "blob:image-2", "relative/map.png", "/tmp/durable.png"],
      },
    });
    expect(imagePathsForActions([generated])).toEqual(["/tmp/durable.png"]);
  });

  it("réduit une commande shell à sa clause significative (rangée d'outil pro)", () => {
    const cmd = 'f=$(find . -name "panel_bayes_JJA.csv" 2>/dev/null | head -1); echo "FILE: $f"';
    const running = tool("c-sig", "Bash", cmd, { status: "inProgress", input: { command: cmd } });
    // assignation déballée, redirection retirée, clauses suivantes coupées —
    // la commande complète reste dans le dépliage, pas dans la ligne de statut
    expect(activeToolLabel(running)).toBe('Running find . -name "panel_bayes_JJA.csv" | head -1');
    const completed = tool("c-sig", "Bash", cmd, { status: "completed", input: { command: cmd } });
    expect(activeToolLabel(completed)).toBe('Ran find . -name "panel_bayes_JJA.csv" | head -1');
  });

  it("une cellule du noyau Python se lit par son but, pas par son code", () => {
    const cell = tool("k1", "mcp__atelier__atelier_python", "", {
      status: "inProgress", source: "mcp",
      input: { action: "run", code: "d = pd.read_csv('panel.csv')", purpose: "Charger le panel des bilans d'hiver" },
    });
    expect(activeToolLabel(cell)).toContain("Charger le panel des bilans d'hiver");
  });

  it("la réduction ne touche pas une commande simple et retombe sur l'entière si vide", () => {
    const simple = tool("c-simple", "Bash", "cargo build --release", { status: "inProgress", input: { command: "cargo build --release" } });
    expect(activeToolLabel(simple)).toBe("Running cargo build --release");
    const redirOnly = tool("c-redir", "Bash", "2>/dev/null", { status: "inProgress", input: { command: "2>/dev/null" } });
    expect(activeToolLabel(redirOnly)).toBe("Running 2>/dev/null");
  });

  it("le ticker sépare le verbe de la commande pour le rendu mono", () => {
    const cmd = 'f=$(find . -name "panel_bayes_JJA.csv" 2>/dev/null | head -1); echo "FILE: $f"';
    const rows = tickerRows([tool("c-mono", "Bash", cmd, { status: "inProgress", input: { command: cmd } })]);
    expect(rows[0].code).toBe('find . -name "panel_bayes_JJA.csv" | head -1');
    expect(rows[0].pre).toBe("Running ");
    expect(rows[0].label).toBe('Running find . -name "panel_bayes_JJA.csv" | head -1');
    // une ligne nominale (tests, lecture) ne porte PAS de segment code
    const nominal = tickerRows([tool("c-tests", "Bash", "npm test", { status: "inProgress", input: { command: "npm test" } })]);
    expect(nominal[0].code).toBeUndefined();
  });

  it("présente les wrappers shell et les actions rapides comme Codex", () => {
    const reading = tool("read", "Bash", "/bin/zsh -lc \"sed -n '1,80p' src/components/chat/PromptInput.tsx\"", {
      status: "completed",
      input: { command: "/bin/zsh -lc \"sed -n '1,80p' src/components/chat/PromptInput.tsx\"" },
    });
    expect(activityIconForAction(reading).cat).toBe("read");
    expect(activeToolLabel(reading)).toBe("Reading PromptInput.tsx");

    const running = tool("test", "Bash", "npm test", { status: "inProgress" });
    const completed = tool("test", "Bash", "npm test", { status: "completed" });
    expect(activeToolLabel(running)).toBe("Running tests");
    expect(activeToolLabel(completed)).toBe("Ran tests");
  });

  it("préfère commandActions à l'heuristique shell pour les lectures Codex", () => {
    const reading = tool("read-structured", "Bash", "pwd && sed -n '1,20p' src/App.tsx", {
      status: "inProgress",
      input: {
        command: "pwd && sed -n '1,20p' src/App.tsx",
        commandActions: [
          { type: "unknown", command: "pwd" },
          { type: "read", command: "sed -n '1,20p' src/App.tsx", name: "App.tsx", path: "/repo/src/App.tsx" },
        ],
      },
    });
    expect(activityIconForAction(reading).cat).toBe("read");
    expect(activeToolLabel(reading)).toBe("Reading App.tsx");
    const completedReading = tool("read-structured", "Bash", "pwd && sed -n '1,20p' src/App.tsx", {
      status: "completed",
      input: reading.kind === "tool_update" ? reading.input : undefined,
    });
    expect(summarizeActivity([completedReading]).label).toBe("Read App.tsx");
  });

  it("présente imageGeneration comme une génération, pas comme un outil générique", () => {
    const generating = tool("image-1", "image_generation", "Scientific map", {
      status: "inProgress",
      source: "codex",
      input: { revisedPrompt: "Scientific map" },
    });
    expect(activityIconForAction(generating).cat).toBe("visualization");
    expect(activeToolLabel(generating)).toBe("Creating Scientific map");
    const completedGeneration = tool("image-1", "image_generation", "Scientific map", {
      status: "completed", source: "codex", input: { revisedPrompt: "Scientific map" },
    });
    expect(summarizeActivity([completedGeneration]).label).toBe("Created Scientific map");
  });

  it("uses the real catalog image for a matching MCP/plugin source", () => {
    const plugins: PluginCatalogEntry[] = [{
      id: "google-drive",
      name: "google-drive",
      displayName: "Google Drive",
      description: "Drive",
      enabled: true,
      icon: "https://example.test/drive.svg",
      skills: [],
    }];
    const action = tool("mcp", "google-drive/search", "search", { source: "mcp" });
    expect(activityIconForAction(action, plugins)).toEqual({
      cat: "integration",
      imageUrl: "https://example.test/drive.svg",
      label: "Google Drive",
    });
  });
});

describe("outil dont l'agent écrit encore les arguments", () => {
  beforeEach(() => { setLanguage("fr"); });
  afterEach(() => { setLanguage("en"); });

  it.each([
    [{ tool: "Write", path: "/projet/analyse/bilan.py" }, "bilan.py"],
    [{ tool: "Bash" }, "Prépare une commande"],
    [{ tool: "Agent" }, "Prépare la mission d’un agent"],
    [{ tool: "AskUserQuestion" }, "Prépare une question"],
    // OpenCode annonce l'outil avant d'en connaître la cible.
    [{ tool: "bash" }, "Prépare une commande"],
    [{ tool: "task" }, "Prépare la mission d’un agent"],
    [{ tool: "write" }, "Modifie des fichiers"],
    [{ tool: "edit" }, "Modifie des fichiers"],
    [{ tool: "apply_patch" }, "Modifie des fichiers"],
    [{ tool: "read" }, "Lit des fichiers"],
    [{ tool: "grep" }, "Recherche"],
    [{ tool: "glob" }, "Recherche"],
    [{ tool: "webfetch" }, "web"],
    [{ tool: "todowrite" }, "Met le plan à jour"],
    [{ tool: "atelier-sessions_atelier_widget" }, "Utilise une intégration"],
    [{ tool: "mcp_atelier-sessions_atelier_widget" }, "Utilise une intégration"],
    [{ tool: "mcp__atelier-sessions__atelier_widget" }, "Utilise une intégration"],
  ])("%o se dit « %s »", (brouillon, attendu) => {
    expect(draftingLabel(brouillon)).toContain(attendu);
  });

  it("un fichier garde les mots de l'étape qui suit : la ligne ne change pas quand il s'écrit", () => {
    const path = "/projet/analyse/bilan.py";
    expect(draftingLabel({ tool: "Write", path })).toBe(activeToolLabel(tool("w", "Write", path, { status: "running" })));
  });
});

describe("truncateToolOutput", () => {
  it("laisse la sortie intacte quand elle fait 6000 caractères ou moins", () => {
    const short = "a".repeat(6000);
    expect(truncateToolOutput(short)).toBe(short);
    expect(truncateToolOutput("")).toBe("");
    expect(truncateToolOutput("petite sortie")).toBe("petite sortie");
  });

  it("garde tête et queue alignées sur des lignes avec un marqueur i18n indiquant le nombre de lignes omises", () => {
    const line = "a".repeat(9); // + "\n" = 10 caractères par ligne
    const raw = Array.from({ length: 1000 }, () => `${line}\n`).join("");
    expect(raw.length).toBe(10000);

    const head = raw.slice(0, 1510); // 151 lignes complètes (0..150), tête étendue à la fin de ligne
    const tail = raw.slice(5510); // lignes 551..999 (449 lignes), queue démarrant à un début de ligne

    const result = truncateToolOutput(raw);
    expect(result).toBe(`${head}${t("chat.output-omitted", { n: 400 })}\n${tail}`);
    // Le serveur en a déjà retiré : le compte est celui de la sortie entière.
    expect(truncateToolOutput(raw, 30_000)).toContain("29400 lines omitted");
    expect(result.startsWith(head)).toBe(true);
    expect(result.endsWith(tail)).toBe(true);
    expect(result).toContain("400 lines omitted");
  });

  it("coupe en son milieu une ligne sans fin, sans rien compter ni casser un caractère", () => {
    for (const raw of ["😀".repeat(20_000), `${"é".repeat(40_000)}\nfin`]) {
      const result = truncateToolOutput(raw);
      expect(result.length).toBeLessThan(6200);
      expect(result).not.toContain("omitted");
      expect(result).toContain("\n…\n");
      expect(result).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
      expect(result.startsWith(raw.slice(0, 1000))).toBe(true);
      expect(result.endsWith(raw.slice(-4000))).toBe(true);
    }
  });

  it("traduit le marqueur selon la langue active", () => {
    const raw = "ligne\n".repeat(2000);
    setLanguage("fr");
    expect(truncateToolOutput(raw)).toContain("lignes omises");
    setLanguage("en");
    expect(truncateToolOutput(raw)).toContain("lines omitted");
  });
});

describe("stripAnsi", () => {
  it("retire les séquences SGR/curseur", () => {
    expect(stripAnsi("\x1b[31mrouge\x1b[0m normal")).toBe("rouge normal");
    expect(stripAnsi("\x1b[2K\x1b[1Gligne")).toBe("ligne");
    expect(stripAnsi("\x1b[?25lcache\x1b[?25h")).toBe("cache");
  });

  it("retire les séquences OSC (titre de fenêtre, hyperliens)", () => {
    expect(stripAnsi("\x1b]0;titre\x07reste")).toBe("reste");
    expect(stripAnsi("avant\x1b]8;;http://example.com\x1b\\après")).toBe("avantaprès");
  });

  it("laisse le texte sans séquences ANSI inchangé", () => {
    expect(stripAnsi("texte normal\nsur deux lignes")).toBe("texte normal\nsur deux lignes");
  });

  it("montre le dernier état d'une ligne réécrite, comme un terminal", () => {
    const barre = ["  0%|     |", " 50%|##   |", "100%|#####|"].join("\r");
    expect(stripAnsi(`début\r\n${barre}\nfini`)).toBe("début\n100%|#####|\nfini");
    // Une barre en cours finit par un retour chariot : son dernier état reste.
    expect(stripAnsi(" 40%\r 50%\r\r")).toBe(" 50%");
    expect(stripAnsi("\x1b[2K\r 12%\x1b[0m\r\x1b[2K 13%")).toBe(" 13%");
    expect(stripAnsi("\r")).toBe("");
  });
});

// État affiché d'un appel d'outil (2026-08-25). Le mot d'état est le SEUL
// élément coloré de la rangée : vert au succès, rouge à l'échec, neutre en
// vol. Une rangée dont l'icône ET le nom ET l'état seraient colorés n'offre
// plus de point d'entrée à l'œil.
describe("état affiché d'un appel d'outil", () => {
  const maj = (over: Partial<Extract<AgentEvent, { kind: "tool_update" }>>) =>
    tool("t1", "bash", "ls", over) as Extract<AgentEvent, { kind: "tool_update" }>;

  it("un statut de succès donne `done`", () => {
    // les providers ne s'accordent ni sur le mot ni sur la casse
    for (const status of ["completed", "complete", "succeeded", "success", "done", "Completed"]) {
      expect(toolOutcome(maj({ status }))).toBe("done");
    }
  });

  it("un code de sortie non nul l'emporte sur un statut de succès", () => {
    expect(toolOutcome(maj({ status: "completed", exitCode: 2 }))).toBe("failed");
  });

  it("un code de sortie nul ne vaut pas échec", () => {
    expect(toolOutcome(maj({ status: "completed", exitCode: 0 }))).toBe("done");
  });

  it("un statut d'échec donne `failed`", () => {
    expect(toolOutcome(maj({ status: "failed" }))).toBe("failed");
  });

  it("un outil encore en vol reste neutre", () => {
    expect(toolOutcome(maj({ status: "running" }))).toBe("running");
    expect(toolOutcome(maj({ status: "" }))).toBe("running");
  });
});

// Les requêtes d'une recherche web multi-requêtes (input.queries, cf. Rust
// web_search_update) se lisent en pilules sous la ligne d'outil ; une requête
// unique reste dans le résumé de la ligne, sans pilule redondante.
describe("pilules de requêtes de recherche web", () => {
  afterEach(cleanup);

  it("une recherche multi-requêtes déplie ses requêtes en pilules", () => {
    renderUi(<ToolOutputLine event={{
      kind: "tool_update", id: "ws1", name: "web_search", status: "completed",
      detail: "a · b", output: "",
      input: { queries: ["grammalecte CLI", "antidote alternative"] },
    } as AgentEvent as Extract<AgentEvent, { kind: "tool_update" }>} />);
    const chips = screen.getByTestId("tool-query-chips");
    expect(chips.textContent).toContain("grammalecte CLI");
    expect(chips.textContent).toContain("antidote alternative");
  });

  it("une requête unique ne produit aucune pilule", () => {
    renderUi(<ToolOutputLine event={{
      kind: "tool_update", id: "ws2", name: "web_search", status: "completed",
      detail: "albedo", output: "", input: { queries: ["albedo"] },
    } as AgentEvent as Extract<AgentEvent, { kind: "tool_update" }>} />);
    expect(screen.queryByTestId("tool-query-chips")).toBeNull();
  });
});

describe("ToolOutputLine — rangée compacte", () => {
  const update = (extra: Record<string, unknown>) => ({
    kind: "tool_update", id: "x", name: "Bash", status: "completed", output: "",
    ...extra,
  } as AgentEvent as Extract<AgentEvent, { kind: "tool_update" }>);
  /** La même rangée, pour un appel que la personne a autorisé. */
  const allowed = (extra: Record<string, unknown>) => (
    <ToolVerdictsContext.Provider value={{ blocking: new Set(), declined: new Set(), allowed: new Map([["x", "command"]]) }}>
      <ToolOutputLine compact event={update(extra)} />
    </ToolVerdictsContext.Provider>);

  it("une recherche en cours dit ce qu'elle cherche, ou l'endroit où elle cherche", () => {
    setLanguage("fr");
    const says = (name: string, detail: string, input: Record<string, unknown> = {}) =>
      activeToolLabel(update({ name, detail, input, status: "inProgress" }));
    expect(says("Grep", "ndsi")).toBe("Cherche « ndsi »");
    expect(says("WebSearch", "albédo des glaciers")).toBe("Cherche « albédo des glaciers » sur le web");
    expect(says("WebFetch", "https://tc.copernicus.org/articles/")).toBe("Consulte https://tc.copernicus.org/articles/");
    const codex = (search: Record<string, string>) => says("Bash", "", { command: "rg ndsi", commandActions: [{ type: "search", ...search }] });
    expect(codex({ query: "ndsi" })).toBe("Cherche « ndsi »");
    expect(codex({ query: "ndsi", path: "src" })).toBe("Recherche dans src");
    // une commande brute ne se lit pas dans une phrase
    expect(says("Bash", "", { command: "grep -rn ndsi src" })).toBe("Recherche dans le code");
    setLanguage("en");
  });

  it("une action réussie ne se signale pas : ni mot d'état ni coche, la colonne reste posée", () => {
    const { container } = renderUi(<ToolOutputLine compact event={update({ name: "Read", input: { file_path: "/a/b/App.tsx" } })} />);
    expect(container.textContent).not.toContain("completed");
    expect(container.querySelector(".tool-status")).toBeTruthy();
    expect(container.querySelector(".tool-status-icon")).toBeNull();
  });

  it("une action autorisée porte le bouclier et son verdict dans la colonne d'état", () => {
    const { container } = renderUi(allowed({ input: { command: "ls" } }));
    const status = container.querySelector(".tool-status") as HTMLElement;
    expect(status).toHaveAttribute("aria-label", t("interaction.cmd-allowed"));
    expect(status.querySelector(".tool-status-icon")).toBeTruthy();
  });

  it("un appel sans succès et le travail en cours passent avant le bouclier", () => {
    const failed = renderUi(allowed({ status: "failed", exitCode: 2 }));
    expect(failed.container.querySelector(".tool-status")).toHaveAttribute("title", t("tools.setback.soft-title"));
    expect(failed.container.querySelector(".tool-status")?.childElementCount).toBe(0);
    failed.unmount();
    const running = renderUi(allowed({ status: "inProgress" }));
    expect(running.container.querySelector(".tool-status .tool-run-ring")).toBeTruthy();
    expect(running.container.querySelector(".tool-status")).not.toHaveAttribute("aria-label");
  });

  it("nomme la cible quand le libellé sémantique reste générique", () => {
    const { container } = renderUi(<ToolOutputLine compact event={update({ input: { command: "npm run build --silent" } })} />);
    expect(container.querySelector(".tool-output-target")?.textContent).toBe("npm run build --silent");
  });

  it("nomme le motif d'une recherche", () => {
    const { container } = renderUi(<ToolOutputLine compact event={update({ name: "Grep", input: { pattern: "albedo" } })} />);
    expect(container.querySelector(".tool-output-target")?.textContent).toBe("albedo");
  });

  // Variante A « rangées calmes » (2026-11-14) : plus aucune croix. Un appel
  // sans succès que l'agent a rattrapé se grise et dit pourquoi en clair.
  it("un raté rattrapé : rangée grisée, raison écrite, ni croix ni rouge", () => {
    const { container } = renderUi(<ToolOutputLine compact event={update({
      name: "Read", status: "failed", durationMs: 1200, input: { file_path: "/tp/Complément_TP2.pdf" },
      output: "File does not exist. Note: your current working directory is /tp.",
    })} />);
    const row = container.querySelector(".tool-output") as HTMLElement;
    expect(row).toHaveClass("is-soft");
    expect(row).not.toHaveClass("failed");
    expect(row.querySelector(".tool-output-why")?.textContent).toBe(t("tools.setback.not-found"));
    // un fichier qu'on n'a pas pu lire ne se dit pas « consulté » : son nom seul
    expect(row.querySelector(".tool-output-name")?.firstChild?.textContent).toBe("Complément_TP2.pdf");
    expect(row.querySelector(".tool-output-target")).toBeNull();
    expect(row.querySelector(".tool-duration")?.textContent).toBe("1.2 s");
    expect(row.querySelector(".tool-status")?.childElementCount).toBe(0);
    expect(row.querySelector(".tool-state-dot")).toBeNull();
    expect(row.querySelector(".tool-output-reason")).toBeNull();
  });

  it("la raison d'un raté : rien trouvé, délai, sinon le code de sortie", () => {
    const why = (extra: Record<string, unknown>) => {
      const view = renderUi(<ToolOutputLine compact event={update({ status: "failed", ...extra })} />);
      const text = view.container.querySelector(".tool-output-why")?.textContent;
      view.unmount();
      return text;
    };
    expect(why({ exitCode: 1, input: { command: "grep -n albedo notes.md" } })).toBe(t("tools.setback.no-match"));
    expect(why({ output: "Command timed out after 2m 0s" })).toBe(t("tools.setback.timeout"));
    expect(why({ exitCode: 2, output: "make: *** [all] Error 2" })).toBe("exit 2");
    expect(why({ output: "boom" })).toBe(t("tools.setback.generic"));
  });

  it("refusée ou interrompue : une décision de l'utilisateur, en gris, avec son glyphe", () => {
    const declined = renderUi(<ToolVerdictsContext.Provider value={{ blocking: new Set(), declined: new Set(["x"]) }}>
      <ToolOutputLine compact event={update({ status: "failed", input: { command: "rm -rf tmp" } })} />
    </ToolVerdictsContext.Provider>);
    expect(declined.container.querySelector(".tool-output")).toHaveClass("is-soft");
    expect(declined.container.querySelector(".tool-output-why")?.textContent).toBe(t("tools.setback.declined"));
    expect(declined.container.querySelector(".tool-status")).toHaveAttribute("aria-label", t("tools.setback.declined-title"));
    expect(declined.container.querySelector(".tool-status .tool-status-icon")).toBeTruthy();
    // l'icône de tête reste celle de la catégorie : l'état a sa colonne
    expect(declined.container.querySelector("[data-activity-icon='command']")).toBeTruthy();
    declined.unmount();
    const stopped = renderUi(<ToolOutputLine compact event={update({ status: "interrupted", input: { command: "python fit.py" } })} />);
    expect(stopped.container.querySelector(".tool-output")).toHaveClass("is-soft");
    expect(stopped.container.querySelector(".tool-output-why")?.textContent).toBe(t("tools.setback.stopped"));
    expect(stopped.container.querySelector("[data-activity-icon='command']")).toBeTruthy();
  });

  it("restée « en cours » dans une réponse finie : ni anneau ni alerte, ce qu'on en sait en mots", () => {
    const running = update({ status: "inProgress", input: { command: "python fit.py" } });
    const alive = renderUi(<ToolOutputLine compact event={running} />);
    expect(alive.container.querySelector(".tool-run-ring")).toBeTruthy();
    alive.unmount();
    for (const verdict of ["unknown", "background"] as const) {
      const view = renderUi(<ToolVerdictsContext.Provider value={{ blocking: new Set(), declined: new Set(), left: new Map([["x", verdict]]) }}>
        <ToolOutputLine compact event={running} />
      </ToolVerdictsContext.Provider>);
      const row = view.container.querySelector(".tool-output") as HTMLElement;
      expect(row).toHaveClass("is-soft");
      expect(row.querySelector(".tool-run-ring, .tool-state-dot")).toBeNull();
      expect(row.querySelector(".tool-output-why")?.textContent).toBe(t(`tools.setback.${verdict}`));
      expect(row.querySelector(".tool-status")).toHaveAttribute("title", t(`tools.setback.${verdict}-title`));
      view.unmount();
    }
  });

  it("l'échec qui arrête le travail : le seul rouge, avec son code et sa raison", () => {
    const { container } = renderUi(<ToolVerdictsContext.Provider value={{ blocking: new Set(["x"]), declined: new Set() }}>
      <ToolOutputLine compact event={update({
        status: "failed", exitCode: 127, input: { command: "libreoffice --convert-to pdf *.docx" },
        output: "zsh:1: command not found: libreoffice\n",
      })} />
    </ToolVerdictsContext.Provider>);
    const row = container.querySelector(".tool-output") as HTMLElement;
    expect(row).toHaveClass("failed");
    expect(row).not.toHaveClass("is-soft");
    expect(row.querySelector(".tool-output-icon")).toHaveAttribute("aria-label", t("chat.action-failed"));
    expect(row.querySelector(".tool-output-icon .tool-state-dot")).toBeTruthy();
    expect(row.querySelector(".tool-status")?.childElementCount).toBe(0);
    expect(row.querySelector(".tool-duration")?.textContent).toBe("exit 127");
    expect(row.querySelector(".tool-output-why")).toBeNull();
    expect(row.querySelector(".tool-output-reason")?.textContent).toBe("zsh:1: command not found: libreoffice");
  });

  it("la phrase de l'agent remplace le libellé générique et la commande", () => {
    const { container } = renderUi(<ToolOutputLine compact event={update({
      input: { command: "for f in a.png b.png; do sips -g pixelWidth \"$f\"; done", description: "Vérifie la largeur des figures" },
    })} />);
    expect(container.querySelector(".tool-output-name")?.textContent).toBe("Vérifie la largeur des figures");
    expect(container.querySelector(".tool-output-target")).toBeNull();
  });

  it("grille fixe : durée, état et chevron toujours posés, même vides", () => {
    const { container } = renderUi(<ToolOutputLine compact event={update({ status: "inProgress", input: { command: "make" } })} />);
    const head = container.querySelector(".tool-output-head") as HTMLElement;
    // le chevron vient de la famille d'icônes : il porte aussi ses classes à elle
    const cells = ["tool-output-icon", "tool-output-name", "tool-duration", "tool-status", "tool-tick"];
    expect([...head.children].map((child) => cells.find((cell) => child.classList.contains(cell)))).toEqual(cells);
    expect(head.querySelector(".tool-status .tool-run-ring")).toBeTruthy();
  });

  it("affiche la durée en compact, et se tait sous une seconde", () => {
    const time = (durationMs: number) => {
      const view = renderUi(<ToolOutputLine compact event={update({ durationMs })} />);
      const text = view.container.querySelector(".tool-duration")?.textContent;
      view.unmount();
      return text;
    };
    expect(time(2400)).toBe("2.4 s");
    expect(time(999)).toBe("");
  });

  it("ouverte : la commande et sa sortie dans une seule boîte, la sortie se copie sans ses couleurs", () => {
    const { container } = renderUi(<ToolOutputLine compact expanded onExpandedChange={() => {}}
      event={update({ input: { command: "make figures" }, output: "\u001b[32mfini\u001b[0m\n" })} />);
    const sheet = container.querySelector(".tool-sheet") as HTMLElement;
    expect([...sheet.querySelectorAll("pre")].map((pre) => pre.textContent?.trim())).toEqual(["make figures", "fini"]);
    expect(sheet.querySelector(".tool-sheet-in")).toHaveClass("is-command");
    expect(sheet.querySelector(".tool-sheet-copy")).toHaveAttribute("aria-label", t("tools.copy-output"));
  });

  it("une lecture ouverte dit son fichier et ses lignes, pas son entrée brute", () => {
    expect(toolInputView({ file_path: "scripts/trace.py", offset: 40, limit: 40 })).toEqual({ lang: "", text: "scripts/trace.py:40-79" });
    expect(toolInputView({ file_path: "scripts/trace.py" })).toEqual({ lang: "", text: "scripts/trace.py" });
    expect(toolInputView({ file_path: "scripts/trace.py", description: "" })).toEqual({ lang: "", text: "scripts/trace.py" });
    expect(toolInputView({ path: "src", pattern: "ndsi" })?.lang).toBe("json");
  });
});

describe("ce que dit une commande pendant qu'elle tourne", () => {
  type Update = Extract<AgentEvent, { kind: "tool_update" }>;
  const bash = (command: string, description?: string): Update =>
    ({ kind: "tool_update", id: "run", name: "Bash", status: "inProgress", output: "", input: { command, description } });

  it("garde la phrase de l'agent, que la commande liste, lise ou calcule", () => {
    expect(activeToolLabel(bash("ls -la these", "Liste le dossier de la thèse"))).toBe("Liste le dossier de la thèse");
    expect(activeToolLabel(bash("cat notes.md | head -50", "Relit les notes"))).toBe("Relit les notes");
    expect(activeToolLabel(bash("make figures", "Trace les figures"))).toBe("Trace les figures");
  });

  it("nomme le dossier qu'elle liste, jamais la commande entière", () => {
    const lists = (command: string) => activeToolLabel(bash(command));
    const place = (target: string) => t("chat.activity-listing-target", { target });
    expect(lists("ls -la these && which pandoc latexmk")).toBe(place("these"));
    expect(lists("ls these | head -5")).toBe(place("these"));
    expect(lists('ls "these finale"')).toBe(place("these finale"));
    expect(lists("ls -la src/components")).toBe(place("components"));
    for (const bare of ["ls", "ls -la", "ls .", "tree -L 2"]) {
      expect(lists(bare), bare).toBe(t("chat.activity-listing"));
    }
  });

  it("parle au présent dans sa rangée, au passé une fois finie", () => {
    const row = (event: Update) => {
      const { container, unmount } = renderUi(<ToolOutputLine compact event={event} />);
      const said = [".tool-output-name", ".tool-output-target"].map((part) => container.querySelector(part)?.textContent ?? "");
      unmount();
      return said;
    };
    expect(row(bash("make figures"))).toEqual(["Runningmake figures", "make figures"]);
    expect(row({ ...bash("make figures"), status: "completed" })).toEqual(["Ran a commandmake figures", "make figures"]);
    expect(row({ ...bash(""), name: "Read", input: { file_path: "/p/plot.py" } })).toEqual(["Reading plot.py", ""]);
  });
});

describe("noms de champs des agents ACP", () => {
  it("nomme le fichier d'OpenCode, qui l'appelle filePath", () => {
    expect(summarizeActivity([tool("t1", "edit", "", { input: { filePath: "/p/src/bilan.py", oldString: "a" } })]).label).toContain("bilan.py");
    expect(toolInputView({ filePath: "/p/bilan.py", content: "print(1)" })).toEqual({ lang: "py", text: "print(1)" });
  });

  it("range fetch avec les lectures du web", () => {
    expect(toolCategory("fetch", "https://exemple.org")).toBe("web");
  });

  it("ne montre jamais deux fois le même passage, quelle que soit la longueur des lignes", () => {
    for (const width of [40, 700, 2_900, 9_000, 18_500]) {
      for (const size of [6_001, 7_400, 20_001, 24_000, 33_000]) {
        const raw = Array.from({ length: Math.ceil(size / 8) }, (_, i) => String(i).padStart(7, "0"))
          .map((word, i) => word + (((i + 1) * 8) % width < 8 ? "\n" : " ")).join("").slice(0, size);
        for (const shown of [truncateToolOutput(raw), toolInputView(raw.length > 20_000 ? { command: raw } : raw)!.text]) {
          const words = shown.match(/\b\d{7}\b/g)!;
          expect(new Set(words).size, `${width} / ${size}`).toBe(words.length);
        }
      }
    }
  });

  it("borne une entrée énorme d'un ancien historique", () => {
    const text = toolInputView({ changes: [{ path: "/p/a.csv", diff: "+1,2\n".repeat(400_000) }] })!.text;
    expect(text.length).toBeLessThan(25_000);
    expect(text).toContain("/p/a.csv");
  });
});

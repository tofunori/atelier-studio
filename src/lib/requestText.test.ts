import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLanguage } from "./i18n";
import { homePaths, requestSubject, requestTitle } from "./requestText";
import type { AgentEvent } from "./ws";

type Request = Extract<AgentEvent, { kind: "interaction" }>;
const request = (over: Partial<Request>): Request => ({
  kind: "interaction", requestId: "r", interactionType: "approval", title: "Exécution de commande", state: "pending", ...over,
}) as Request;

beforeEach(() => setLanguage("fr"));
afterEach(() => setLanguage("fr"));

describe("requestTitle : les titres du serveur, dans la langue de l'app", () => {
  // claude_permissions.rs, codex_approvals.rs, antigravity.rs et send.rs écrivent ces titres-là
  it.each([
    ["Exécution de commande", "Exécuter", "Run"],
    ["Modification de fichiers", "Modifier", "Edit"],
    ["Plan prêt à exécuter", "Plan prêt à exécuter", "Plan ready to run"],
    ["Permissions additionnelles", "Autorisations supplémentaires", "Additional permissions"],
    ["Accès au réseau", "Accès au réseau", "Network access"],
    ["Saisie dans un terminal", "Saisir dans le terminal", "Type in the terminal"],
    ["L'agent a besoin d'une réponse", "L’agent a besoin d’une réponse", "The agent needs an answer"],
    ["Claude a des questions", "Claude a des questions", "Claude has questions"],
    ["Kimi a une question", "Kimi a une question", "Kimi has a question"],
    ["MCP gbrain", "gbrain demande une réponse", "gbrain needs an answer"],
    ["Outil gbrain - query", "Outil gbrain - query", "Tool gbrain - query"],
    ["Outil MCP", "Outil MCP", "MCP tool"],
  ])("%s", (title, fr, en) => {
    expect(requestTitle(title)).toBe(fr);
    setLanguage("en");
    expect(requestTitle(title)).toBe(en);
  });

  it("un titre écrit par l'agent reste tel quel", () => {
    expect(requestTitle("Quelle région ?")).toBe("Quelle région ?");
  });
});

describe("requestSubject : ce qu'on autorise, en un mot", () => {
  it("la première ligne du détail, chemins personnels raccourcis ; sinon le titre", () => {
    expect(requestSubject(request({ detail: "cd /home/camille/projet\nmake" }))).toBe("cd ~/projet");
    expect(requestSubject(request({ title: "Outil gbrain" }))).toBe("Outil gbrain");
  });

  it("tous les fichiers d'une modification", () => {
    expect(requestSubject(request({ title: "Modification de fichiers", detail: "a.py\n/home/camille/b.md" }))).toBe("a.py, ~/b.md");
  });
});

it("homePaths ne touche qu'aux vrais dossiers personnels", () => {
  expect(homePaths("/Users/camille/these/fig.png")).toBe("~/these/fig.png");
  expect(homePaths("cp '/home/camille/a' /tmp")).toBe("cp '~/a' /tmp");
  expect(homePaths("/data/Users/camille/x")).toBe("/data/Users/camille/x");
});

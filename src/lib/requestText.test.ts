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
    ["Exécution de Python", "Exécuter en Python", "Run Python"],
    ["Arrêt du calcul Python", "Arrêter le calcul Python", "Stop the Python run"],
    ["Redémarrage de Python", "Redémarrer Python", "Restart Python"],
    ["Installation de paquets Python", "Installer des paquets", "Install packages"],
    ["Retrait de paquets Python", "Retirer des paquets", "Remove packages"],
    ["Message à un autre chat", "Écrire à un autre chat", "Message another chat"],
    ["Délégation à un spécialiste", "Confier à un spécialiste", "Hand to a specialist"],
    ["Ouverture d'un chat", "Ouvrir un chat", "Open a chat"],
    ["Modification d'un document Word", "Modifier un document Word", "Edit a Word document"],
    ["Annotation d'un document", "Annoter un document", "Annotate a document"],
    ["Outil d'Atelier", "Outil d’Atelier", "Atelier tool"],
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

  it("tous les fichiers d'une modification, tous les paquets d'une installation", () => {
    expect(requestSubject(request({ title: "Modification de fichiers", detail: "a.py\n/home/camille/b.md" }))).toBe("a.py, ~/b.md");
    expect(requestSubject(request({ title: "Installation de paquets Python", detail: "xarray\nnumpy>=2.1" }))).toBe("xarray, numpy>=2.1");
  });

  it("le but d'un calcul, jamais sa première ligne d'import", () => {
    const python = { title: "Exécution de Python", detail: "import numpy as np\nnp.mean(x)" };
    expect(requestSubject(request({ ...python, reason: "Moyenne de l'albédo" }))).toBe("Moyenne de l'albédo");
    expect(requestSubject(request(python))).toBe("Exécuter en Python");
  });

  it("un outil : le document qu'il lit, sinon son nom, jamais ses arguments", () => {
    expect(requestSubject(request({ title: "Outil d'Atelier", detail: "Documents Word · TP2/a.docx" }))).toBe("TP2/a.docx");
    expect(requestSubject(request({ title: "Outil d'Atelier", detail: "Widgets" }))).toBe("Outil d’Atelier");
    expect(requestSubject(request({ title: "Outil github/create_issue", detail: "title : Bogue" }))).toBe("Outil github/create_issue");
  });
});

it("homePaths ne touche qu'aux vrais dossiers personnels", () => {
  expect(homePaths("/Users/camille/these/fig.png")).toBe("~/these/fig.png");
  expect(homePaths("cp '/home/camille/a' /tmp")).toBe("cp '~/a' /tmp");
  expect(homePaths("/data/Users/camille/x")).toBe("/data/Users/camille/x");
});

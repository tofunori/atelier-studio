// « Permis dans ce chat » : ce que le chat a déjà permis se lit en clair et se
// retire d'un clic (2026-12-23). Les règles sont celles que le serveur garde
// (permissions.rs), écrites à la façon de chaque agent.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ChatGrants from "./ChatGrants";
import { setLanguage } from "../../lib/i18n";
import type { GrantId, PermissionGrants } from "../../lib/ws";

afterEach(cleanup);
beforeEach(() => setLanguage("fr"));

const GRANTS: PermissionGrants = {
  atelier: { rules: ["Atelier(lire)", "mcp__atelier-sessions__atelier_python"] },
  claude: {
    rules: [
      "Read(//Users/camille/Donnees/2026/**)", "Edit(//tmp/essai/**)", "Bash(echo \\(essai\\) *)",
      "WebFetch(domain:cryosphere.example)", "WebSearch", "mcp__ragdoc__search", "Task",
    ],
    directories: ["/home/camille/figures"],
  },
  antigravity: { rules: ["cmd:ls -la /home/camille", "mcp:mcp_atelier_sessions_atelier_docx", "mcp:mcp_ragdoc_search"] },
};

const show = (provider: string, grants = GRANTS, onForget: (grant: GrantId) => void = () => {}) =>
  render(<ChatGrants grants={grants} provider={provider} onForget={onForget} />);
const rows = () => screen.queryAllByRole("listitem").map((row) => row.firstElementChild!.textContent!.replace(/\s/g, " "));
const crosses = () => screen.getAllByRole("button");

describe("ChatGrants", () => {
  it("dit chaque accord en clair, ceux d'Atelier d'abord ; une commande reste telle quelle", () => {
    show("claude");
    expect(screen.getByRole("region", { name: "Permis dans ce chat" })).toBeInTheDocument();
    expect(rows()).toEqual([
      "Outils d’Atelier : lire et afficher", "Python",
      "Lire dans ~/Donnees/2026", "Modifier dans /tmp/essai", "echo (essai) *",
      "Ouvrir cryosphere.example", "Chercher sur le web", "Outil ragdoc/search", "Task",
      "Travailler dans ~/figures",
    ]);
    expect(screen.getByText("echo (essai) *").tagName).toBe("CODE");
  });

  it("ne montre que les accords de l'agent du chat, écrits à sa façon", () => {
    show("antigravity");
    expect(rows()).toEqual([
      "Outils d’Atelier : lire et afficher", "Python", "ls -la /home/camille", "Documents Word", "Outil ragdoc_search",
    ]);
  });

  it("parle anglais dans une app en anglais", () => {
    setLanguage("en");
    show("claude");
    expect(screen.getByRole("region", { name: "Allowed in this chat" })).toBeInTheDocument();
    expect(rows()).toEqual([
      "Atelier’s tools: read and display", "Python",
      "Read in ~/Donnees/2026", "Edit in /tmp/essai", "echo (essai) *",
      "Open cryosphere.example", "Search the web", "Tool ragdoc/search", "Task",
      "Work in ~/figures",
    ]);
    expect(crosses()[0]).toHaveAccessibleName("Remove: Atelier’s tools: read and display");
  });

  it("retire l'accord exact, une règle comme un dossier", () => {
    const forget = vi.fn();
    show("claude", GRANTS, forget);
    fireEvent.click(screen.getByRole("button", { name: /echo \(essai\)/ }));
    fireEvent.click(within(screen.getAllByRole("listitem").pop()!).getByRole("button"));
    expect(forget.mock.calls).toEqual([[{ rule: "Bash(echo \\(essai\\) *)" }], [{ directory: "/home/camille/figures" }]]);
  });

  it("une règle gardée deux fois ne fait qu'une rangée", () => {
    show("claude", { atelier: { rules: ["WebSearch"] }, claude: { rules: ["WebSearch"] } });
    expect(rows()).toEqual(["Chercher sur le web"]);
  });

  it("n'apparaît pas sans accord", () => {
    const { container } = show("codex", { atelier: { rules: [] }, claude: { rules: ["WebSearch"] } });
    expect(container).toBeEmptyDOMElement();
  });

  it("au clavier, la rangée retirée laisse la main à celle qui prend sa place", () => {
    const only = (rules: string[]) => <ChatGrants grants={{ claude: { rules } }} provider="claude" onForget={() => {}} />;
    const { rerender } = render(only(["Bash(a)", "Bash(b)", "Bash(c)"]));
    const leave = (at: number, left: string[]) => {
      crosses()[at].focus();
      fireEvent.click(crosses()[at]);
      rerender(only(left));
    };
    leave(1, ["Bash(a)", "Bash(c)"]);
    expect(document.activeElement).toBe(crosses()[1]);
    leave(1, ["Bash(a)"]);
    expect(document.activeElement).toBe(crosses()[0]);
    leave(0, []);
    expect(rows()).toEqual([]);
  });
});

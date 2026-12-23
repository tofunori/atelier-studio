// HarnessInteraction (plan 025, step 5) — RTL : la carte interaction émet le
// CustomEvent "interaction-answer" avec la réponse exacte du contrat
// (approval → {allow}, user_input → {answers}, mcp_elicitation → {action,
// content?}), les valeurs secret ne touchent JAMAIS le DOM après envoi, les
// états finaux sont non éditables, et tous les contrôles sont focusables.
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { HarnessInteraction, type InteractionEvent } from "./HarnessInteraction";
import { setLanguage, t } from "../../lib/i18n";

afterEach(cleanup);
beforeEach(() => setLanguage("fr"));
// libellés évalués au niveau module → langue fixée AVANT (patron ChatHeader.test)
setLanguage("fr");

const THREAD = "thread-A";

function makeEvent(over: Partial<InteractionEvent> = {}): InteractionEvent {
  return {
    kind: "interaction",
    requestId: "req-001",
    interactionType: "approval",
    title: "Exécuter `git push` ?",
    detail: "git push origin main",
    state: "pending",
    ...over,
  } as InteractionEvent;
}

/** Capture les CustomEvent "interaction-answer" émis pendant le test. */
function captureAnswers() {
  const details: { threadId: string; requestId: string; response: unknown }[] = [];
  const listener = (e: Event) => details.push((e as CustomEvent).detail);
  window.addEventListener("interaction-answer", listener);
  return { details, dispose: () => window.removeEventListener("interaction-answer", listener) };
}

describe("HarnessInteraction — formulaire user_input", () => {
  const form = () =>
    makeEvent({
      requestId: "req-form",
      interactionType: "user_input",
      title: "L'agent a besoin de précisions",
      detail: undefined,
      fields: [
        {
          id: "q1",
          question: "Quel dossier cibler ?",
          header: "Contexte",
          options: [{ label: "src" }, { label: "gallery", description: "galerie vendorisée" }],
          allowOther: true,
        },
        { id: "q2", question: "Jeton API ?", secret: true },
      ],
    });

  it("options + Other + secret : Submit émet answers complet ; la valeur secrète ne reste PAS dans le DOM", () => {
    const cap = captureAnswers();
    try {
      const { container } = render(<HarnessInteraction event={form()} threadId={THREAD} />);

      // une question à la fois : l'en-tête devient l'onglet de la question
      expect(screen.getByRole("tab", { name: "Contexte" })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByText("Quel dossier cibler ?")).toBeInTheDocument();

      // q1 : choisir « Autre » puis taper la réponse libre
      fireEvent.click(screen.getByRole("radio", { name: t("interaction.other") }));
      fireEvent.change(screen.getByPlaceholderText(t("interaction.other-placeholder")), {
        target: { value: "docs/media" },
      });

      // q2 : deuxième onglet, champ secret → input type=password
      fireEvent.click(screen.getByRole("button", { name: t("interaction.next") }));
      const secret = screen.getByLabelText("Jeton API ?") as HTMLInputElement;
      expect(secret.type).toBe("password");
      fireEvent.change(secret, { target: { value: "s3cret-tok" } });

      fireEvent.click(screen.getByRole("button", { name: t("interaction.submit") }));
      expect(cap.details).toEqual([
        {
          threadId: THREAD,
          requestId: "req-form",
          response: { answers: { q1: "docs/media", q2: "s3cret-tok" } },
        },
      ]);

      // après envoi : formulaire démonté, la valeur secrète n'existe plus dans
      // le DOM (ni innerHTML ni un input résiduel), et le résumé ne la cite pas
      expect(container.querySelector("input")).toBeNull();
      expect(document.body.innerHTML).not.toContain("s3cret-tok");
      expect(screen.getByText(t("interaction.answered-title"))).toBeInTheDocument();
    } finally {
      cap.dispose();
    }
  });

  it("choisir une option listée l'envoie telle quelle ; Cancel émet answers vide", () => {
    const cap = captureAnswers();
    try {
      render(<HarnessInteraction event={form()} threadId={THREAD} />);
      fireEvent.click(screen.getByRole("radio", { name: "src" }));
      fireEvent.click(screen.getByRole("button", { name: t("interaction.next") }));
      fireEvent.click(screen.getByRole("button", { name: t("interaction.submit") }));
      expect((cap.details[0].response as { answers: Record<string, string> }).answers.q1).toBe("src");

      cleanup();
      cap.details.length = 0;
      render(<HarnessInteraction event={form()} threadId={THREAD} />);
      fireEvent.click(screen.getByRole("button", { name: t("interaction.cancel") }));
      expect(cap.details).toEqual([
        { threadId: THREAD, requestId: "req-form", response: { answers: {} } },
      ]);
    } finally {
      cap.dispose();
    }
  });

  it("navigation clavier : radios, champ texte et boutons sont focusables", () => {
    const { container } = render(<HarnessInteraction event={form()} threadId={THREAD} />);
    expect(container.querySelectorAll('[data-slot="field"]')).toHaveLength(1);
    const radio = screen.getByRole("radio", { name: "src" });
    radio.focus();
    expect(document.activeElement).toBe(radio);
    fireEvent.click(screen.getByRole("tab", { name: "2" }));
    expect(container.querySelectorAll('[data-slot="field-label"]')).toHaveLength(1);

    const secret = screen.getByLabelText("Jeton API ?");
    secret.focus();
    expect(document.activeElement).toBe(secret);

    const submit = screen.getByRole("button", { name: t("interaction.submit") });
    submit.focus();
    expect(document.activeElement).toBe(submit);
  });
});

describe("HarnessInteraction — questions de Claude (carte sobre)", () => {
  const claudeQuestions = (over: Partial<InteractionEvent> = {}) => makeEvent({
    requestId: "req-cq",
    interactionType: "user_input",
    title: "Claude a des questions",
    detail: undefined,
    fields: [
      { id: "q0", header: "Portée", question: "Quelle période ?", allowOther: true, options: [
        { label: "Depuis l'envoi (Recommended)", description: "Depuis le brouillon du 19 octobre" },
        { label: "Tout l'historique" },
      ] },
      { id: "q1", header: "Format", question: "Quel format ?", allowOther: true, options: [
        { label: "Markdown (Recommended)" }, { label: "Word (.docx)" },
      ] },
    ],
    ...over,
  });

  it("titre traduit, « (Recommended) » rendu en pastille, libellé d'origine renvoyé", () => {
    const cap = captureAnswers();
    try {
      render(<HarnessInteraction event={claudeQuestions()} threadId={THREAD} />);
      expect(screen.getByText(t("interaction.title-questions", { name: "Claude" }))).toBeInTheDocument();
      expect(screen.queryByText(/\(Recommended\)/)).toBeNull();
      expect(screen.getByText(t("interaction.recommended"))).toBeInTheDocument();
      expect(screen.getByText("Depuis le brouillon du 19 octobre")).toBeInTheDocument();
      // une seule question affichée ; la seconde attend son onglet
      expect(screen.queryByText("Quel format ?")).toBeNull();
      fireEvent.click(screen.getByRole("radio", { name: "Depuis l'envoi" }));
      expect(screen.getByRole("radio", { name: "Depuis l'envoi" })).toHaveAttribute("aria-checked", "true");
      fireEvent.click(screen.getByRole("button", { name: t("interaction.next") }));
      expect(screen.getByText("Quel format ?")).toBeInTheDocument();
      expect(screen.getByText("2 / 2")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("radio", { name: "Word (.docx)" }));
      fireEvent.click(screen.getByRole("button", { name: t("interaction.submit") }));
      expect(cap.details[0].response).toEqual({ answers: { q0: "Depuis l'envoi (Recommended)", q1: "Word (.docx)" } });
    } finally {
      cap.dispose();
    }
  });

  it("clavier : 1–n choisit dans la question affichée, Entrée avance puis envoie", () => {
    const cap = captureAnswers();
    try {
      render(<HarnessInteraction event={claudeQuestions()} threadId={THREAD} />);
      fireEvent.keyDown(window, { key: "2" });
      expect(screen.getByRole("radio", { name: "Tout l'historique" })).toHaveAttribute("aria-checked", "true");
      fireEvent.keyDown(window, { key: "Enter" });
      fireEvent.keyDown(window, { key: "1" });
      fireEvent.keyDown(window, { key: "Enter" });
      expect(cap.details[0].response).toEqual({ answers: { q0: "Tout l'historique", q1: "Markdown (Recommended)" } });
    } finally {
      cap.dispose();
    }
  });

  it("répondue : repliée en une ligne avec les réponses, sans « (Recommended) »", () => {
    const { container } = render(
      <HarnessInteraction
        event={claudeQuestions({ state: "answered", answerSummary: "Portée: Depuis l'envoi (Recommended) · Format: Word (.docx)" })}
        threadId={THREAD}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(t("interaction.answered-title"))).toBeInTheDocument();
    expect(screen.getByText("Portée")).toBeInTheDocument();
    expect(screen.getByText("Depuis l'envoi")).toBeInTheDocument();
    expect(container.textContent).not.toContain("Recommended");
  });
});

describe("HarnessInteraction — mcp_elicitation", () => {
  it("formulaire MCP : Submit émet {action:'accept', content} ; Cancel émet {action:'decline'}", () => {
    const cap = captureAnswers();
    try {
      const ev = makeEvent({
        requestId: "req-mcp",
        interactionType: "mcp_elicitation",
        title: "Serveur gbrain",
        fields: [{ id: "scope", question: "Portée ?", options: [{ label: "lecture" }, { label: "écriture" }] }],
      });
      render(<HarnessInteraction event={ev} threadId={THREAD} />);
      fireEvent.click(screen.getByRole("radio", { name: "lecture" }));
      fireEvent.click(screen.getByRole("button", { name: t("interaction.submit") }));
      expect(cap.details).toEqual([
        { threadId: THREAD, requestId: "req-mcp", response: { action: "accept", content: { scope: "lecture" } } },
      ]);

      cleanup();
      cap.details.length = 0;
      render(<HarnessInteraction event={ev} threadId={THREAD} />);
      fireEvent.click(screen.getByRole("button", { name: t("interaction.cancel") }));
      expect(cap.details).toEqual([
        { threadId: THREAD, requestId: "req-mcp", response: { action: "decline" } },
      ]);
    } finally {
      cap.dispose();
    }
  });

  it("mode URL : affiche le domaine seul, « Ouvrir » émet accept SANS window.open", () => {
    const cap = captureAnswers();
    const openSpy = vi.spyOn(window, "open");
    try {
      const ev = makeEvent({
        requestId: "req-url",
        interactionType: "mcp_elicitation",
        title: "Authentification requise",
        detail: undefined,
        urlDomain: "auth.example.com",
      });
      render(<HarnessInteraction event={ev} threadId={THREAD} />);
      expect(screen.getByText(t("interaction.url-ask", { domain: "auth.example.com" }))).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: t("interaction.open") }));
      expect(cap.details).toEqual([
        { threadId: THREAD, requestId: "req-url", response: { action: "accept" } },
      ]);
      // le frontend ne navigue JAMAIS lui-même : le sidecar/l'OS gère l'ouverture
      expect(openSpy).not.toHaveBeenCalled();

      cleanup();
      cap.details.length = 0;
      render(<HarnessInteraction event={ev} threadId={THREAD} />);
      fireEvent.click(screen.getByRole("button", { name: t("interaction.deny") }));
      expect(cap.details).toEqual([
        { threadId: THREAD, requestId: "req-url", response: { action: "decline" } },
      ]);
    } finally {
      openSpy.mockRestore();
      cap.dispose();
    }
  });
});

describe("HarnessInteraction — états finaux non éditables", () => {
  // carte MCP sans formulaire (les approbations ont leur propre carte, ApprovalCard)
  it.each([
    ["answered", "accepté", t("interaction.accepted-title")],
    ["answered", "refusé", t("interaction.declined-title")],
    ["declined", undefined, t("interaction.declined-title")],
    ["expired", undefined, t("interaction.expired-title")],
  ] as const)("état %s, résumé « %s » : une ligne, aucun contrôle", (state, answerSummary, verdict) => {
    const ev = makeEvent({ interactionType: "mcp_elicitation", state, answerSummary });
    const { container } = render(<HarnessInteraction event={ev} threadId={THREAD} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.querySelector("input")).toBeNull();
    expect(screen.getByText(verdict)).toBeInTheDocument();
    // ce qui a été accepté ou refusé reste lisible
    expect(screen.getByText("git push origin main")).toBeInTheDocument();
    expect(container.querySelector(".int-card.is-final")).toBeTruthy();
  });

  it("des questions laissées sans réponse se lisent « Refusé », jamais « Répondu »", () => {
    const ev = makeEvent({
      interactionType: "user_input", title: "Claude a une question", detail: undefined, state: "answered", answerSummary: "",
      fields: [{ id: "q0", question: "Quelle période ?", options: [{ label: "Juillet" }] }],
    });
    render(<HarnessInteraction event={ev} threadId={THREAD} />);
    expect(screen.getByText(t("interaction.declined-title"))).toBeInTheDocument();
    expect(screen.queryByText(t("interaction.answered-title"))).toBeNull();
  });
});

describe("HarnessInteraction — choix dynamiques Kimi (plan 046)", () => {

  it("question à valeurs opaques : affiche le label, renvoie la value", () => {
    const cap = captureAnswers();
    try {
      render(
        <HarnessInteraction
          event={makeEvent({
            requestId: "req-q",
            interactionType: "user_input",
            title: "Kimi a une question",
            fields: [
              {
                id: "q0",
                question: "Quelle couleur ?",
                options: [
                  { label: "Rouge", value: "q0_opt_0" },
                  { label: "Vert", value: "q0_opt_1" },
                ],
              },
            ],
          })}
          threadId={THREAD}
        />,
      );
      // Les ids wire ne sont pas visibles — seuls les labels le sont.
      expect(screen.getByText("Vert")).toBeInTheDocument();
      expect(screen.queryByText("q0_opt_1")).toBeNull();
      fireEvent.click(screen.getByText("Vert"));
      fireEvent.click(screen.getByRole("button", { name: t("interaction.submit") }));
      expect(cap.details).toEqual([
        { threadId: THREAD, requestId: "req-q", response: { answers: { q0: "q0_opt_1" } } },
      ]);
    } finally {
      cap.dispose();
    }
  });

  it("Annuler la question émet {answers:{}} (⇒ cancelled côté provider)", () => {
    const cap = captureAnswers();
    try {
      render(
        <HarnessInteraction
          event={makeEvent({
            requestId: "req-skip",
            interactionType: "user_input",
            fields: [
              { id: "q0", question: "?", options: [{ label: "A", value: "q0_opt_0" }] },
            ],
          })}
          threadId={THREAD}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: t("interaction.cancel") }));
      expect(cap.details).toEqual([
        { threadId: THREAD, requestId: "req-skip", response: { answers: {} } },
      ]);
    } finally {
      cap.dispose();
    }
  });
});

describe("HarnessInteraction — Claude Code (choix du terminal, questions, plan)", () => {

  it("question à choix multiples : les options cochées partent jointes, « Autre » compris", () => {
    const cap = captureAnswers();
    try {
      render(
        <HarnessInteraction
          event={makeEvent({
            requestId: "req-multi",
            interactionType: "user_input",
            title: "Claude a une question",
            fields: [{
              id: "q0", question: "Quelles figures ?", header: "Figures", multiSelect: true, allowOther: true,
              options: [{ label: "Carte" }, { label: "Série", description: "Albédo JJA" }, { label: "Histogramme" }],
            }],
          })}
          threadId={THREAD}
        />,
      );
      fireEvent.click(screen.getByRole("checkbox", { name: "Carte" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "Série" }));
      fireEvent.click(screen.getByRole("checkbox", { name: t("interaction.other") }));
      fireEvent.change(screen.getByLabelText(t("interaction.other-placeholder")), { target: { value: "Profil" } });
      fireEvent.click(screen.getByRole("button", { name: t("interaction.submit") }));
      expect(cap.details[0].response).toEqual({ answers: { q0: "Carte, Série, Profil" } });
    } finally {
      cap.dispose();
    }
  });

});

import { describe, expect, it } from "vitest";
import {
  archivedUserEvent,
  attachmentsOfMessage,
  loosePictures,
  goalInPrompt,
  outgoingTurn,
  parseGoalCommand,
  promptWithAttachments,
  provisionalTitle,
  providerTurnOptions,
  structuredTurnInputs,
  supportsStructuredInputs,
  userBubbleAttachmentFields,
  withoutBubble,
} from "./turnPayload";
import { buildAnnotationBlock } from "./annotations";
import type { DraftAttachment, QueuedTurn } from "./chatDraftStore";
import type { AgentEvent } from "./ws";

const file: DraftAttachment = { name: "plot.py", lines: "3-9", text: "/p/plot.py (p.L3-9) : « … »" };
const paste: DraftAttachment = { name: "Collage", lines: null, kind: "paste", text: "a\nb\nc" };
const figure: DraftAttachment = {
  name: "albedo.png", lines: null, text: "/p/albedo.png", imageUrl: "blob:fig",
  notes: [{ n: 1, text: "pic" }] as DraftAttachment["notes"],
};
const snapshot: DraftAttachment = { name: "capture.png", lines: null, text: "/tmp/c.png", imageUrl: "blob:snap" };

describe("promptWithAttachments", () => {
  it("préfixe les pièces jointes au prompt", () => {
    expect(promptWithAttachments("Question", [])).toBe("Question");
    expect(promptWithAttachments("Question", [file, paste])).toBe(`${file.text}\n\n${paste.text}\n\nQuestion`);
    expect(promptWithAttachments("", [file])).toBe(file.text);
  });
});

describe("userBubbleAttachmentFields", () => {
  it("nomme les fichiers avec leurs lignes et garde les collages à part", () => {
    expect(userBubbleAttachmentFields([file, paste])).toEqual({
      label: "plot.py (lines 3-9)",
      files: [{ name: "plot.py", lines: "3-9" }],
      pastes: [{ name: "Collage", text: "a\nb\nc" }],
    });
  });

  it("garde le chemin d'un fichier joint et la notice d'une référence Zotero pour leurs cartes", () => {
    const pdf: DraftAttachment = { name: "s41561.pdf", lines: null, path: "/u/Downloads/s41561.pdf", kind: "file", text: "Fichier joint : /u/Downloads/s41561.pdf" };
    const zotero: DraftAttachment = {
      name: "@smith2024", lines: "2024", kind: "zotero", text: "<zotero-reference/>",
      preview: { title: "Glacier darkening", rows: [{ label: "Year", value: "2024" }, { label: "Journal", value: "The Cryosphere" }] },
    };
    expect(userBubbleAttachmentFields([pdf, zotero])).toEqual({
      label: "s41561.pdf · @smith2024 (lines 2024)",
      files: [
        { name: "s41561.pdf", path: "/u/Downloads/s41561.pdf", kind: "file" },
        { name: "@smith2024", kind: "zotero", title: "Glacier darkening", journal: "The Cryosphere", year: "2024" },
      ],
    });
  });

  it("une figure annotée garde vignette, nom et notes ; une simple capture n'a que sa vignette", () => {
    expect(userBubbleAttachmentFields([figure])).toEqual({
      imageUrl: "blob:fig", label: "albedo.png", files: [{ name: "albedo.png" }], notes: figure.notes,
    });
    expect(userBubbleAttachmentFields([snapshot])).toEqual({ imageUrl: "blob:snap" });
  });
});

describe("archivedUserEvent", () => {
  it("archive le texte, le nom, les collages avec leur nombre de lignes et les images locales", () => {
    expect(archivedUserEvent({ text: "Q", ts: 5, label: "plot.py" }, [paste], ["/tmp/c.png"])).toEqual({
      kind: "user", text: "Q", ts: 5, label: "plot.py",
      pastes: [{ name: "Collage", lines: 3, text: "a\nb\nc" }],
      imagePaths: ["/tmp/c.png"],
    });
    expect(archivedUserEvent({ text: "Q", ts: 5 }, [], [])).toEqual({ kind: "user", text: "Q", ts: 5 });
    expect(archivedUserEvent({ text: "", ts: 5, label: "a.pdf", files: [{ name: "a.pdf", path: "/p/a.pdf" }] }, [], []))
      .toEqual({ kind: "user", text: "", ts: 5, label: "a.pdf", files: [{ name: "a.pdf", path: "/p/a.pdf" }] });
  });
});

describe("entrées structurées", () => {
  it("dépendent de la capability, Codex par défaut", () => {
    expect(supportsStructuredInputs(undefined, "codex")).toBe(true);
    expect(supportsStructuredInputs(undefined, "claude")).toBe(false);
    expect(supportsStructuredInputs({ skillsAttach: true } as never, "kimi")).toBe(true);
  });

  it("ne produit rien quand le prompt texte suffit", () => {
    expect(structuredTurnInputs(true, "P", [], [], null)).toBeUndefined();
    expect(structuredTurnInputs(false, "P", ["/i.png"], [], null)).toBeUndefined();
  });

  it("joint images, skills de plugin et SKILL.md du catalogue", () => {
    const inputs = structuredTurnInputs(true, "P", ["/i.png"], [{ name: "lint", path: "/s/lint", type: "mention" }],
      { name: "figures", path: "/s/figures/SKILL.md" });
    expect(inputs?.[0]).toEqual(expect.objectContaining({ type: "text" }));
    expect((inputs?.[0] as { text: string }).text.startsWith("P\n\n")).toBe(true);
    expect(inputs?.slice(1)).toEqual([
      { type: "local_image", path: "/i.png" },
      { type: "mention", name: "lint", path: "/s/lint" },
      { type: "skill", name: "figures", path: "/s/figures/SKILL.md" },
    ]);
  });
});

describe("providerTurnOptions", () => {
  it("n'envoie Fast, recherche web et dossiers additionnels qu'à Codex", () => {
    const turn = { model: "m", effort: "", permissionMode: "ask", fastMode: true, webSearch: true, additionalDirectories: ["/d"] };
    expect(providerTurnOptions({ provider: "codex", ...turn })).toEqual({
      model: "m", permissionMode: "ask", fastMode: true, webSearch: true, additionalDirectories: ["/d"],
    });
    expect(providerTurnOptions({ provider: "claude", ...turn })).toEqual({ model: "m", permissionMode: "ask" });
  });
});

describe("parseGoalCommand", () => {
  it("lit l'objectif, l'effacement et ignore le reste", () => {
    expect(parseGoalCommand("/goal")).toEqual({ arg: "", isClear: false });
    expect(parseGoalCommand("  /goal  finir la figure 3 ")).toEqual({ arg: "finir la figure 3", isClear: false });
    expect(parseGoalCommand("/goal STOP")).toEqual({ arg: "STOP", isClear: true });
    expect(parseGoalCommand("/goals")).toBeNull();
    expect(parseGoalCommand("fixe un /goal")).toBeNull();
  });
});

describe("goalInPrompt", () => {
  it("sépare l'objectif de ce que l'agent lit, passages annotés compris", () => {
    expect(goalInPrompt(" /goal finir la figure 3 ")).toEqual({ objective: "finir la figure 3", prompt: "finir la figure 3" });
    const block = buildAnnotationBlock([{ text: "seuil hypsométrique", kind: "an", note: "à quelle altitude ?" }]);
    expect(goalInPrompt(`${block}\n\n/goal finir la figure 3`)).toEqual({
      objective: "finir la figure 3", prompt: `${block}\n\nfinir la figure 3`,
    });
  });

  it("ne voit pas d'objectif dans les autres messages", () => {
    for (const prompt of ["", "/goal", "/goal clear", "/goals finir", "fixe un /goal finir", "/compact"]) {
      expect(goalInPrompt(prompt), prompt).toBeNull();
    }
  });
});

const turn = (over: Partial<QueuedTurn> = {}): QueuedTurn => ({
  id: "m-1", prompt: "trace la carte", provider: "claude", model: "opus", effort: "high", permissionMode: "acceptEdits",
  fastMode: false, attachments: [], webSearch: false, additionalDirectories: [], pluginSkills: [], autoReview: null, createdAt: 1, ...over,
});
const target = { id: "t-1", projectRoot: "/p" };

describe("outgoingTurn", () => {
  it("construit la bulle et la charge utile avec le même identifiant et le même texte", () => {
    const { bubble, payload } = outgoingTurn({
      turn: turn({ attachments: [paste] }), target, mode: "steer", capabilities: undefined, pluginSkills: [], commands: [], kb: null,
    });
    expect(bubble).toMatchObject({ kind: "user", text: "trace la carte", meta: { provisional: true, messageId: "m-1" } });
    expect(payload).toMatchObject({
      threadId: "t-1", projectRoot: "/p", provider: "claude", clientMessageId: "m-1", mode: "steer",
      prompt: `${paste.text}\n\ntrace la carte`, displayEvent: { kind: "user", text: "trace la carte" },
    });
    expect(payload).not.toHaveProperty("handoffFromThreadId");
    expect(payload).not.toHaveProperty("autoReview");
  });

  it("un objectif Codex part avec son message, qui montre la commande tapée", () => {
    const { bubble, payload } = outgoingTurn({
      turn: turn({ provider: "codex", prompt: "/goal finir la figure 2", attachments: [paste] }),
      target, mode: "queue", handoffFromThreadId: "t-0", capabilities: undefined, pluginSkills: [], commands: [],
      kb: { count: 1, titles: ["Note"] },
    });
    expect(bubble).toMatchObject({ text: "/goal finir la figure 2", kb: { count: 1, titles: ["Note"] } });
    expect(payload).toMatchObject({
      prompt: `${paste.text}\n\nfinir la figure 2`, goal: "finir la figure 2",
      displayEvent: { text: "/goal finir la figure 2" }, handoffFromThreadId: "t-0",
    });
  });

  it("chez un autre agent, `/goal` reste sa propre commande", () => {
    const { payload } = outgoingTurn({
      turn: turn({ prompt: "/goal finir la figure 2" }),
      target, mode: "queue", capabilities: undefined, pluginSkills: [], commands: [], kb: null,
    });
    expect(payload.prompt).toBe("/goal finir la figure 2");
    expect(payload).not.toHaveProperty("goal");
  });
});

describe("images d'un message", () => {
  const image = (name: string): DraftAttachment => ({ name, lines: null, text: name, path: `figures/${name}`, imageUrl: `blob:${name}` });

  it("la bulle garde toutes celles qu'on a vues ; l'agent reçoit celles qu'il sait lire", () => {
    const { bubble, payload } = outgoingTurn({
      turn: turn({ attachments: [image("carte.png"), image("coupe.svg"), { ...file, path: "/p/plot.py" }] }), target,
      mode: "steer", capabilities: undefined, pluginSkills: [], commands: [], kb: null,
    });
    const shown = ["/p/figures/carte.png", "/p/figures/coupe.svg"];
    expect(bubble).toMatchObject({ imagePaths: shown });
    expect(payload.displayEvent).toMatchObject({ imagePaths: shown });
    expect(payload.attachments).toEqual([{ path: "/p/figures/carte.png" }]);
  });

  it("une image déjà sur sa carte de fichier ne se montre pas deux fois", () => {
    expect(loosePictures({
      imagePaths: ["/p/a.png", "/p/figures/b.png", "/collees/c.png"],
      files: [{ name: "a.png", path: "/p/a.png" }, { name: "b.png", path: "./figures/b.png" }, { name: "sans chemin" }],
    })).toEqual(["/collees/c.png"]);
    expect(loosePictures({})).toEqual([]);
  });
});

describe("provisionalTitle", () => {
  it("coupe à quarante caractères, jamais au milieu d'un caractère", () => {
    expect(provisionalTitle(turn({ prompt: "  trace la carte  " }))).toBe("trace la carte");
    const long = `${"a".repeat(39)}🧊 suite`;
    expect(provisionalTitle(turn({ prompt: long }))).toBe(`${"a".repeat(39)}🧊`);
  });

  it("prend ce que la bulle montre, et le contenu joint quand rien n'est tapé", () => {
    expect(provisionalTitle(turn({ prompt: "finir la figure 2", display: "/goal finir la figure 2" }))).toBe("/goal finir la figure 2");
    expect(provisionalTitle(turn({ prompt: "", attachments: [file] }))).toBe([...promptWithAttachments("", [file])].slice(0, 40).join(""));
  });
});

describe("withoutBubble", () => {
  const provisional = (messageId: string): AgentEvent => ({ kind: "user", text: messageId, ts: 1, meta: { provisional: true, messageId } });
  const reply = { kind: "text", text: "réponse" } as AgentEvent;

  it("retire la bulle refusée, rien d'autre", () => {
    expect(withoutBubble([reply, provisional("m-1"), reply], "m-1")).toEqual([reply, reply]);
  });

  it("laisse une bulle que le serveur a écrite, et la même liste quand rien ne change", () => {
    const written = { kind: "user", text: "m-1", meta: { schemaVersion: 1, eventId: "e", messageId: "m-1" } } as unknown as AgentEvent;
    const list = [written, reply];
    expect(withoutBubble(list, "m-1")).toBe(list);
    expect(withoutBubble(list, "inconnu")).toBe(list);
  });
});

describe("attachmentsOfMessage", () => {
  it("refait les fichiers, les images et les collages d'un message envoyé", () => {
    const event = {
      kind: "user", text: "Q", imageUrl: "blob:fig", notes: [{ n: 1, text: "pic" }],
      imagePaths: ["/p/albedo.png"],
      files: [{ name: "plot.py", path: "/p/plot.py", lines: "3-9" }],
      pastes: [{ name: "Collage", lines: 3, text: "a\nb\nc" }],
    } as unknown as AgentEvent;
    const [image, code, pasted] = attachmentsOfMessage(event);
    expect(image).toMatchObject({ path: "/p/albedo.png", imageUrl: "blob:fig", notes: [{ n: 1, text: "pic" }] });
    expect(image.text).toContain("/p/albedo.png");
    expect(image.text).toContain("[1] pic");
    expect(code).toMatchObject({ name: "plot.py", lines: "3-9", path: "/p/plot.py" });
    expect(code.text).toContain("/p/plot.py");
    expect(code.text).toContain("lignes 3-9");
    expect(pasted).toMatchObject({ kind: "paste", text: "a\nb\nc" });
  });

  it("cite une référence et nomme ce dont le contenu n'est pas archivé", () => {
    const [reference, quote] = attachmentsOfMessage({
      kind: "user", text: "Q",
      files: [
        { name: "@smith2024", kind: "zotero", title: "Glacier darkening", journal: "The Cryosphere", year: "2024" },
        { name: "« un passage »" },
      ],
    } as unknown as AgentEvent);
    expect(reference.text).toContain('citekey="smith2024"');
    expect(reference.text).toContain("titre : Glacier darkening");
    expect(quote.text).toBe("Joint au message d'origine : « un passage »");
  });

  it("n'ajoute rien à un message sans pièce jointe, ni à autre chose qu'un message", () => {
    expect(attachmentsOfMessage({ kind: "user", text: "Q" } as AgentEvent)).toEqual([]);
    expect(attachmentsOfMessage({ kind: "text", text: "R" } as AgentEvent)).toEqual([]);
    expect(attachmentsOfMessage(undefined)).toEqual([]);
  });

  it("les annotations d'un message corrigé ne deviennent pas des pièces jointes", () => {
    const text = `${buildAnnotationBlock([{ text: "un passage", kind: "an", note: "à revoir" }])}\n\ncorrige`;
    expect(attachmentsOfMessage({ kind: "user", text } as AgentEvent)).toEqual([]);
  });
});

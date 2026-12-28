import { describe, expect, it } from "vitest";
import {
  archivedUserEvent,
  goalInPrompt,
  messageSubject,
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
const snapshot: DraftAttachment = { name: "capture.png", lines: null, text: "/tmp/c.png", path: "/tmp/c.png", imageUrl: "blob:snap" };

describe("promptWithAttachments", () => {
  it("préfixe les pièces jointes au prompt", () => {
    expect(promptWithAttachments("Question", [])).toBe("Question");
    expect(promptWithAttachments("Question", [file, paste])).toBe(`${file.text}\n\n${paste.text}\n\nQuestion`);
    expect(promptWithAttachments("", [file])).toBe(file.text);
  });
});

describe("userBubbleAttachmentFields", () => {
  it("nomme les fichiers avec leurs lignes et garde les collages à part", () => {
    expect(userBubbleAttachmentFields([file, paste], "/p")).toEqual({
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
    expect(userBubbleAttachmentFields([pdf, zotero], "/p")).toEqual({
      label: "s41561.pdf · @smith2024 (lines 2024)",
      files: [
        { name: "s41561.pdf", path: "/u/Downloads/s41561.pdf", kind: "file" },
        { name: "@smith2024", kind: "zotero", title: "Glacier darkening", journal: "The Cryosphere", year: "2024" },
      ],
    });
  });

  it("garde toutes les images, à part des fichiers, avec leur chemin complet et leurs notes", () => {
    const relative: DraftAttachment = { name: "carte.png", lines: null, text: "figures/carte.png", path: "figures/carte.png", imageUrl: "blob:carte" };
    expect(userBubbleAttachmentFields([figure, file, snapshot, relative], "/p")).toEqual({
      images: [
        { name: "albedo.png", src: "blob:fig", notes: figure.notes },
        { name: "capture.png", path: "/tmp/c.png", src: "blob:snap" },
        { name: "carte.png", path: "/p/figures/carte.png", src: "blob:carte" },
      ],
      label: "plot.py (lines 3-9)",
      files: [{ name: "plot.py", lines: "3-9" }],
    });
  });

  it("montre en image un collage dont l'aperçu est perdu, mais en carte une image prise avec « Joindre un fichier »", () => {
    const pasted: DraftAttachment = { name: "coller-1787605830634.png", lines: null, text: "…", path: "/app/coller-1787605830634.png" };
    const joined: DraftAttachment = { name: "carte.png", lines: null, text: "…", path: "/p/carte.png", kind: "file" };
    expect(userBubbleAttachmentFields([pasted, joined], "/p")).toEqual({
      images: [{ name: "coller-1787605830634.png", path: "/app/coller-1787605830634.png" }],
      label: "carte.png",
      files: [{ name: "carte.png", path: "/p/carte.png", kind: "file" }],
    });
  });
});

describe("messageSubject", () => {
  it("nomme un message sans un mot par ce que la personne y a mis", () => {
    const pasted: DraftAttachment = { name: "coller-1787605830634.png", lines: null, text: "…", path: "/app/coller-1787605830634.png" };
    const zotero: DraftAttachment = { name: "@smith2024", lines: "2024", kind: "zotero", text: "<zotero-reference/>", preview: { title: "Glacier darkening", rows: [] } };
    const passage: DraftAttachment = {
      name: "ch1.tex", lines: "12", kind: "file", pdfAnnotation: { origin: "", rel: "ch1.tex", id: "1" }, path: "/p/ch1.tex",
      text: "/p/ch1.tex (L12) : « Le seuil vaut 0,6 »\nCommentaire : Pourquoi 0,6 ?",
    };
    expect(messageSubject([figure])).toBe("pic");
    expect(messageSubject([passage])).toBe("Pourquoi 0,6 ?");
    expect(messageSubject([paste, zotero, file])).toBe("a, Glacier darkening, plot.py");
    expect(messageSubject([pasted, pasted, snapshot])).toBe("Pasted image, capture.png");
  });
});

describe("archivedUserEvent", () => {
  it("archive le texte, les collages avec leur nombre de lignes et les images sans leur aperçu", () => {
    const images = [{ name: "c.png", path: "/tmp/c.png", src: "data:image/png;base64,xyz", notes: figure.notes }];
    expect(archivedUserEvent({ text: "Q", ts: 5, label: "plot.py", images, pastes: [{ name: "Collage", text: "a\nb\nc" }] }, ["/tmp/c.png"])).toEqual({
      kind: "user", text: "Q", ts: 5, label: "plot.py",
      pastes: [{ name: "Collage", lines: 3, text: "a\nb\nc" }],
      images: [{ name: "c.png", path: "/tmp/c.png", notes: figure.notes }],
      imagePaths: ["/tmp/c.png"],
    });
    expect(archivedUserEvent({ text: "Q", ts: 5 }, [])).toEqual({ kind: "user", text: "Q", ts: 5 });
    expect(archivedUserEvent({ text: "", ts: 5, label: "a.pdf", files: [{ name: "a.pdf", path: "/p/a.pdf" }] }, []))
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
    expect(payload).not.toHaveProperty("subject");
  });

  it("une note du Word part à l'agent et reste dans la bulle ; le titre garde les mots de la personne", () => {
    const text = "/p/these.docx (p307) : « La neige réfléchit »\nCommentaire : Ajoute une référence";
    const note: DraftAttachment = { name: "these.docx", lines: null, path: "/p/these.docx", kind: "file", text };
    const sent = (prompt: string) => outgoingTurn({
      turn: turn({ prompt, attachments: [note] }), target, mode: "steer", capabilities: undefined, pluginSkills: [], commands: [], kb: null,
    });
    expect(sent("").bubble.text).toBe(text);
    expect(sent("").payload).toMatchObject({ prompt: text, displayEvent: { text }, subject: "Ajoute une référence" });
    expect(sent("Réponds").payload).toMatchObject({ prompt: `${text}\n\nRéponds`, displayEvent: { text: `Réponds\n\n${text}` }, subject: "Réponds" });
    expect(provisionalTitle(turn({ prompt: "", attachments: [note] }))).toBe("Ajoute une référence");
    expect(provisionalTitle(turn({ prompt: "Réponds", attachments: [note] }))).toBe("Réponds");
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

  it("une commande reste reconnaissable à côté de ce qui l'accompagne", () => {
    const typed = (over: Partial<QueuedTurn>) => outgoingTurn({
      turn: turn(over), target, mode: "steer", capabilities: undefined, pluginSkills: [], commands: [], kb: null,
    }).payload.typed;
    const notes = buildAnnotationBlock([{ text: "seuil", kind: "an", note: "à quelle altitude ?" }]);
    expect(typed({ prompt: "/essai un  deux", attachments: [paste] })).toBe("/essai un  deux");
    expect(typed({ prompt: `${notes}\n\n/essai un` })).toBe("/essai un");
    // Seule, elle est tout le message.
    expect(typed({ prompt: "/essai un" })).toBeUndefined();
    expect(typed({ prompt: "regarde /essai", attachments: [paste] })).toBeUndefined();
    // L'objectif Codex part à part, sans sa commande.
    expect(typed({ provider: "codex", prompt: "/goal finir", attachments: [paste] })).toBeUndefined();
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
    const kept = ["carte.png", "coupe.svg"].map((name) => ({ name, path: `/p/figures/${name}` }));
    expect(bubble.images).toEqual(kept.map((picture) => ({ ...picture, src: `blob:${picture.name}` })));
    expect(payload.displayEvent).toMatchObject({ images: kept, imagePaths: ["/p/figures/carte.png"] });
    expect(payload.attachments).toEqual([{ path: "/p/figures/carte.png" }]);
  });
});

describe("provisionalTitle", () => {
  it("coupe à quarante caractères, jamais au milieu d'un caractère", () => {
    expect(provisionalTitle(turn({ prompt: "  trace la carte  " }))).toBe("trace la carte");
    const long = `${"a".repeat(39)}🧊 suite`;
    expect(provisionalTitle(turn({ prompt: long }))).toBe(`${"a".repeat(39)}🧊`);
  });

  it("prend ce que la bulle montre, et ce qu'on y a mis quand rien n'est tapé", () => {
    expect(provisionalTitle(turn({ prompt: "finir la figure 2", display: "/goal finir la figure 2" }))).toBe("/goal finir la figure 2");
    expect(provisionalTitle(turn({ prompt: "", attachments: [file] }))).toBe("plot.py");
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

// La place de chaque rangée. Ce qu'on a lu en direct, ce qu'un historique
// tardif complète et ce que la réouverture rejoue doivent donner le même ordre,
// sans rien écrire deux fois.
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "./ws";
import {
  materializeHarnessHistory,
  mergeHarnessHistory,
  reduceHarnessEvent,
  reduceHarnessEvents,
  replaceHarnessHistory,
} from "./harnessEvents";

type Extra = Record<string, unknown>;

/** Événement du serveur : la séquence donne l'identité et l'heure. */
function signe(sequence: number, ev: Extra, meta: Extra = {}): AgentEvent {
  return {
    ...ev,
    meta: {
      schemaVersion: 1, eventId: `e${sequence}`, provider: "codex", threadId: "t", turnId: "tour-1",
      sequence, ts: 1_000 + sequence, durable: true, origin: "provider", ...meta,
    },
  } as AgentEvent;
}

const question = (seq: number, text = "Lis") => signe(seq, { kind: "user", text });
const pense = (seq: number, text: string, meta: Extra = {}) => signe(seq, { kind: "thinking_delta", text }, { durable: false, ...meta });
const pensee = (seq: number, text: string, meta: Extra = {}) => signe(seq, { kind: "thinking", text }, meta);
const ecrit = (seq: number, text: string, meta: Extra = {}) => signe(seq, { kind: "delta", text }, { durable: false, ...meta });
const texte = (seq: number, text: string, meta: Extra = {}) => signe(seq, { kind: "text", text }, meta);
const titre = (seq: number, detail: string) => signe(seq, { kind: "tool", name: "__thinking-step", detail });
const commande = (seq: number, status: string, id = "cmd") =>
  signe(seq, { kind: "tool_update", id, name: id, status, output: "" }, { itemId: id });
const fin = (seq: number) => signe(seq, { kind: "done", ok: true, result: "" });
/** Ce qui s'écrit, redit en entier. `debut` : la séquence de son premier morceau. */
const redit = (kind: "stream_set" | "thinking_set") => (seq: number, debut: number, text: string) =>
  signe(seq, { kind, text, ts: 1_000 + debut }, { durable: false, origin: "atelier" });
const [texteRedit, penseeRedite] = [redit("stream_set"), redit("thinking_set")];

const direct = (events: AgentEvent[], depart: AgentEvent[] = []) => events.reduce(reduceHarnessEvent, depart);

/** Ce qu'on lit, dans l'ordre. */
function lu(list: AgentEvent[]): string[] {
  return list.map((ev) => {
    if (ev.kind === "tool") return `titre ${ev.detail}`;
    if (ev.kind === "tool_update") return `${ev.name} ${ev.status}`;
    return "text" in ev ? `${ev.kind} ${ev.text}` : ev.kind;
  });
}

describe("la place d'une pensée", () => {
  it("Codex : les titres se posent devant la pensée qui les contient, comme à la relecture", () => {
    const tour = [
      question(1),
      pense(2, "**Lecture du réducteur**"), titre(3, "Lecture du réducteur"),
      pense(4, "\n\nJe relis.\n\n**Plan**"), titre(5, "Plan"),
      pense(6, "\n\nJe corrige."),
    ];
    const enCours = direct(tour);
    expect(lu(enCours)).toEqual([
      "user Lis", "titre Lecture du réducteur", "titre Plan",
      "thinking_live **Lecture du réducteur**\n\nJe relis.\n\n**Plan**\n\nJe corrige.",
    ]);
    const finie = pensee(7, "**Lecture du réducteur**\n\nJe relis.\n\n**Plan**\n\nJe corrige.");
    const journal = [...tour, finie].filter((ev) => ev.kind !== "thinking_delta");
    expect(lu(direct([finie], enCours))).toEqual(lu(materializeHarnessHistory(journal)));
    expect(lu(reduceHarnessEvents([], [...tour, finie]))).toEqual(lu(materializeHarnessHistory(journal)));
  });

  it("une pensée mêlée à la réponse ne laisse aucun morceau derrière elle", () => {
    // Kimi, Grok, OpenCode, Antigravity : l'alternance ne ferme ni l'une ni l'autre
    const enCours = [question(1), pense(2, "Je cherche. "), ecrit(3, "Voici "), pense(4, "Je vérifie."), ecrit(5, "la réponse.")];
    const finis = [pensee(6, "Je cherche. Je vérifie."), texte(7, "Voici la réponse.")];
    const attendu = ["user Lis", "thinking Je cherche. Je vérifie.", "text Voici la réponse."];
    expect(lu(direct([...enCours, ...finis]))).toEqual(attendu);
    expect(lu(materializeHarnessHistory([question(1), ...finis]))).toEqual(attendu);
  });

  it("une pensée coupée par un message se pose sous lui, comme à la relecture", () => {
    const tour = [question(1), pense(2, "Je cherche. "), question(3, "Et la figure ?"), pense(4, "J'ajoute la figure."), pensee(5, "Je cherche. J'ajoute la figure.")];
    const attendu = ["user Lis", "user Et la figure ?", "thinking Je cherche. J'ajoute la figure."];
    expect(lu(direct(tour))).toEqual(attendu);
    expect(lu(materializeHarnessHistory(tour.filter((ev) => ev.kind !== "thinking_delta")))).toEqual(attendu);
  });

  it("une pensée restée sans fin garde son texte quand la suivante se termine", () => {
    expect(lu(direct([
      pense(1, "Première piste."), commande(2, "running"), commande(3, "completed"),
      pense(4, "Seconde piste."), pensee(5, "Seconde piste."),
    ]))).toEqual(["thinking_live Première piste.", "cmd completed", "thinking Seconde piste."]);
  });

  it("chaque pensée complète reste où elle s'est faite", () => {
    // les remonter sur la première les plaçait toutes en tête à la réouverture
    const tour = (meta: Extra[]) => materializeHarnessHistory([
      pensee(1, "Let me follow...", meta[0]), texte(2, "Je lis le passage."), pensee(3, "Let me read the references.", meta[1]),
    ]);
    const attendu = ["thinking Let me follow...", "text Je lis le passage.", "thinking Let me read the references."];
    for (const provider of ["claude", "codex", "kimi"]) expect(lu(tour([{ provider }, { provider }]))).toEqual(attendu);
    // Grok aussi, depuis que le serveur nomme ses pensées
    expect(lu(tour([{ provider: "grok", itemId: "a" }, { provider: "grok", itemId: "b" }]))).toEqual(attendu);
  });
});

describe("la place d'un événement manqué", () => {
  it("se lit sous la commande commencée avant lui et finie après", () => {
    const vu = direct([question(1), commande(5, "running"), commande(50, "completed")]);
    const complet = mergeHarnessHistory(vu, [question(1), commande(50, "completed"), texte(30, "Je relis pendant ce temps."), texte(60, "Fini.")]);
    expect(lu(complet)).toEqual(["user Lis", "cmd completed", "text Je relis pendant ce temps.", "text Fini."]);
  });

  it("une commande manquée se lit au-dessus de ce qui s'est écrit pendant qu'elle tournait", () => {
    const vu = direct([question(1), texte(30, "Je relis pendant ce temps.")]);
    const finie = { ...commande(50, "completed"), startedAt: 1_005 } as AgentEvent;
    expect(lu(mergeHarnessHistory(vu, [question(1), finie, texte(30, "Je relis pendant ce temps.")])))
      .toEqual(["user Lis", "cmd completed", "text Je relis pendant ce temps."]);
  });

  it("ne remet pas les morceaux déjà recollés", () => {
    const grok = { provider: "grok" };
    const morceaux = [
      pensee(2, "The user wants me to read CLA", grok), pensee(3, "UDE.md and ", grok), pensee(4, "summarize.", grok),
      texte(5, "À VÉ", grok), texte(6, "RIFIER", grok),
    ];
    expect(lu(mergeHarnessHistory(direct(morceaux), [question(1), ...morceaux])))
      .toEqual(["user Lis", "thinking The user wants me to read CLAUDE.md and summarize.", "text À VÉRIFIER"]);
  });

  it("un texte repris après une coupure se lit sous ce qui a été manqué", () => {
    // la connexion tombe après « Voici le », et revient quand la suite s'écrit
    const vu = direct([question(1), ecrit(2, "Voici le "), ecrit(61, "Et maintenant ")]);
    const manque = [question(1), texte(40, "Voici le plan."), commande(41, "running"), commande(50, "completed")];
    const attendu = ["user Lis", "text Voici le plan.", "cmd completed"];
    const [complet, remplace] = [mergeHarnessHistory(vu, manque), replaceHarnessHistory(vu, manque, 50)];
    for (const list of [complet, remplace]) {
      expect(lu(list).slice(0, 3)).toEqual(attendu);
      expect(lu(direct([texte(70, "Et maintenant la figure.")], list))).toEqual([...attendu, "text Et maintenant la figure."]);
    }
  });
});

describe("l'historique complet qui remplace la conversation", () => {
  const journal = [question(1), pensee(20, "Je cherche."), texte(30, "La réponse entière."), fin(40)];

  it("ferme la bulle dont il contient la fin", () => {
    const vu = direct([question(1), pense(10, "Je cher"), ecrit(25, "La répon")]);
    expect(lu(replaceHarnessHistory(vu, journal, 40)))
      .toEqual(["user Lis", "thinking Je cherche.", "text La réponse entière.", "done"]);
  });

  it("garde ouverte celle qui s'écrit encore, à sa place", () => {
    const vu = direct([question(1), pensee(20, "Je cherche."), ecrit(25, "La répon")]);
    expect(lu(replaceHarnessHistory(vu, journal.slice(0, 2), 20)))
      .toEqual(["user Lis", "thinking Je cherche.", "streaming La répon"]);
  });

  it("garde le texte d'une réponse coupée sans texte final", () => {
    const vu = direct([question(1), ecrit(25, "La répon")]);
    expect(lu(replaceHarnessHistory(vu, [question(1), fin(40)], 40))).toEqual(["user Lis", "text La répon", "done"]);
  });
});

describe("ce que le serveur redit d'une réponse qui s'écrit", () => {
  it("ouvrir la conversation au milieu d'une réponse montre tout ce qui est déjà écrit", () => {
    const enCours = direct([penseeRedite(40, 2, "Je cherche. "), texteRedit(41, 3, "Voici ")], [question(1)]);
    expect(lu(enCours)).toEqual(["user Lis", "thinking_live Je cherche. ", "streaming Voici "]);
    const finis = [ecrit(42, "la réponse."), pensee(43, "Je cherche."), texte(44, "Voici la réponse.")];
    expect(lu(direct(finis, enCours))).toEqual(["user Lis", "thinking Je cherche.", "text Voici la réponse."]);
  });

  it("qui arrive en cours de phrase en retrouve le début, chaque chose à sa place", () => {
    const vu = direct([question(1), ecrit(30, "réponse."), pense(31, "Je vérifie.")]);
    expect(lu(direct([penseeRedite(40, 2, "Je cherche. Je vérifie."), texteRedit(41, 3, "Voici la réponse.")], vu)))
      .toEqual(["user Lis", "thinking_live Je cherche. Je vérifie.", "streaming Voici la réponse."]);
  });

  it("un trou laissé par une coupure se comble, la suite s'y ajoute", () => {
    const vu = direct([question(1), ecrit(2, "Un, "), ecrit(9, "quatre, ")]);
    const comble = direct([texteRedit(10, 2, "Un, deux, trois, quatre, "), ecrit(11, "cinq.")], vu);
    expect(lu(comble)).toEqual(["user Lis", "streaming Un, deux, trois, quatre, cinq."]);
  });

  it("qui n'a rien manqué ne voit rien bouger", () => {
    const vu = direct([question(1), pense(2, "Je cherche. "), ecrit(3, "Voici "), pense(4, "Je vérifie."), ecrit(5, "la réponse.")]);
    const apres = direct([penseeRedite(10, 2, "Je cherche. Je vérifie."), texteRedit(11, 3, "Voici la réponse.")], vu);
    expect(lu(apres)).toEqual(lu(vu));
    expect(apres.map((row, index) => row === vu[index])).toEqual([true, true, false, false]);
    expect(lu(direct([pense(12, " Encore.")], apres))[3]).toBe("thinking_live Je vérifie. Encore.");
  });

  it("le texte d'avant une coupure ne reste pas collé à celui d'après", () => {
    const vu = direct([question(1), ecrit(2, "Voici le "), ecrit(61, "Et maintenant ")]);
    const manque = [question(1), texte(40, "Voici le plan."), commande(41, "running"), commande(50, "completed")];
    const suite = texteRedit(62, 60, "Et maintenant ");
    const attendu = ["user Lis", "text Voici le plan.", "cmd completed", "streaming Et maintenant "];
    expect(lu(direct([suite], mergeHarnessHistory(vu, manque)))).toEqual(attendu);
    expect(lu(mergeHarnessHistory(direct([suite], vu), manque))).toEqual(attendu);
    expect(lu(replaceHarnessHistory(direct([suite], vu), manque, 50))).toEqual(attendu);
  });

  it("un début que l'agent abandonne sans le récrire se retire, la suite se lit sous la commande", () => {
    const retrait = (seq: number, kind: "stream_set" | "thinking_set") => signe(seq, { kind, text: "" }, { durable: false });
    const tour = [
      question(1), pense(2, "Je cherche. "), ecrit(3, "Le glacier perd "), pense(4, "Je vérifie."), ecrit(5, "de la"),
      retrait(6, "thinking_set"), retrait(7, "stream_set"), commande(8, "completed"), ecrit(9, "Voici la réponse."),
    ];
    const attendu = ["user Lis", "cmd completed", "streaming Voici la réponse."];
    expect(lu(direct(tour))).toEqual(attendu);
    expect(lu(reduceHarnessEvents([], tour))).toEqual(attendu);
  });

  it("une commande redite avant l'historique garde sa place et son chrono", () => {
    const etat = { ...commande(50, "running"), output: "12 %", startedAt: 1_005 } as AgentEvent;
    const journal = [question(1), commande(5, "running"), texte(30, "Je relis pendant ce temps.")];
    for (const list of [mergeHarnessHistory([etat], journal), direct([etat], materializeHarnessHistory(journal))]) {
      expect(lu(list)).toEqual(["user Lis", "cmd running", "text Je relis pendant ce temps."]);
      expect(list[1]).toMatchObject({ output: "12 %", startedAt: 1_005 });
    }
  });
});

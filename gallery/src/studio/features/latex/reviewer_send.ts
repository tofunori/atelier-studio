/** Le renvoi en Word : un fichier neuf, remis au texte du .tex, à renvoyer au
 *  relecteur. Le serveur l'écrit (`POST /review/send`, feedback/send.rs) ; ici
 *  se tranche ce qu'il demande avant d'écrire, et se lit ce qu'il a donné. */

import {clip, plural, reviewerName, shortDate, type ReviewSent, type SentLeft} from "./reviewer_notes";
import type {CardContent, CardLine, CardRow, StepCard} from "./reviewer_card";

/** Un renvoi ; ce que l'auteur tranche s'y ajoute. */
interface SendOrder {
  /** Avec ce qui a changé depuis ce que le relecteur a lu. */
  tracked: boolean;
  /** Le Word d'où partir : un des deux proposés, ou un fichier. */
  from?: string;
  file?: File;
  /** Partir du texte enregistré, quoi qu'il reste à enregistrer. */
  asSaved?: boolean;
  numbers?: "fresh" | "old";
}

/** Un Word d'où partir : le plus proche du texte, ou le dernier commenté. */
interface StartingWord {
  id: string;
  name: string;
  why: "text" | "talk";
  /** Heure de son dernier commentaire. */
  said: string;
}

/** Écrit, ou une chose à trancher avant. */
interface SendAnswer {
  sent?: ReviewSent;
  unsaved?: string[];
  between?: StartingWord[];
  compile?: boolean;
}

export interface ReviewerSendHost {
  window: Window;
  card: StepCard;
  /** Appelle une route de la revue ; échoue avec ce que le serveur en dit. */
  ask(route: string, query: Record<string, string>, init?: RequestInit): Promise<Record<string, unknown>>;
  /** Ce que le bouton montre pendant ce temps ; rien : c'est fini. */
  working(label?: string): void;
  /** Un .docx choisi sur le disque. */
  choose(then: (file: File) => void): void;
  /** Enregistre le fichier ouvert ; `false` : refusé, et la page l'a dit. */
  saveSource(): Promise<boolean>;
  /** Compile le document ; `false` : il ne compile pas. */
  compile(): Promise<boolean>;
  openFile(path: string, line?: number): void;
  /** Un Word de plus est inscrit. */
  onSent(): Promise<void>;
  onError(message: string): void;
}

export interface ReviewerSendController {
  /** Texte propre, ou changements en suivi ? */
  menu(under?: HTMLElement | null): void;
  /** Ce que le dernier renvoi a donné, et la suite. */
  show(sent: ReviewSent, next: readonly CardRow[]): void;
}

/** Ce qui reste à reprendre à la main (`Left`, atelier-docx). */
const LEFT: Record<string, string> = {
  table: "Tableau", figure: "Figure", image: "Image refaite depuis", math: "Équation", number: "Numéro", cite: "Citation", work: "Référence",
  ref: "Renvoi", note: "Note de bas de page", level: "Niveau de titre", front: "Auteurs", place: "A changé de place", field: "Citation sans lien Zotero",
  extra: "N’est plus dans le LaTeX", file: "Fichier illisible", refused: "Refusé par Word",
};

const baseName = (path: string): string => path.split("/").pop() || path;
const listed = (names: readonly string[]): string => names.length > 1 ? `${names.slice(0, -1).join(", ")} et ${names.at(-1)}` : names[0] || "";

/** « 12 passages et 3 références changés ». */
export function changesText({changed, added, removed, listed: entered, unlisted}: ReviewSent["counts"]): string {
  const passages = changed + added + removed, references = entered + unlisted;
  if (!passages && !references) return "Aucun changement";
  const what = [passages && plural(passages, "passage"), references && plural(references, "référence")].filter(Boolean).join(" et ");
  return `${what} ${passages ? "changé" : "changée"}${passages + references > 1 ? "s" : ""}`;
}

/** Ce que l'auteur doit savoir de ce Word avant de l'envoyer. */
export function sentLines(sent: ReviewSent, change?: CardRow): CardLine[] {
  const says: CardLine[] = [{text: sent.name, title: true}, {text: `${changesText(sent.counts)} depuis`, file: sent.from.name, act: change}];
  if (sent.numbers === "old") says.push({text: "Numéros des figures et des équations : ceux d’avant tes dernières retouches."});
  for (const {reviewer, comments} of sent.absent) {
    says.push({text: `${plural(comments, "commentaire")} de ${reviewerName({author: reviewer})} n’y ${comments > 1 ? "sont" : "est"} pas.`});
  }
  if (!sent.path) says.push({text: "Ce fichier n’est plus à sa place."});
  return says;
}

export function leftRow({why, file, line, text}: SentLeft, open: (path: string, line: number) => void): CardRow {
  const label = LEFT[why] || "À vérifier", said = clip(why === "image" ? baseName(text) : text, 90);
  return {
    label: said || label,
    hint: [file && baseName(file), line && `l. ${line}`, said && label].filter(Boolean).join(" · "),
    stays: true,
    run: file && line ? () => open(file, line) : undefined,
  };
}

export function createReviewerSend(host: ReviewerSendHost): ReviewerSendController {
  const {card, window: win} = host;
  const onMac = !/Linux|Win/i.test(win.navigator.platform);

  function menu(under?: HTMLElement | null): void {
    card.open({label: "Envoyer en Word", rows: [
      {label: "Texte propre", run: () => void send({tracked: false})},
      {label: "Avec mes changements en suivi", run: () => void send({tracked: true})},
    ]}, under);
  }

  const another = (order: SendOrder, label: string, hint?: string): CardRow =>
    ({label, hint, run: () => host.choose(file => void send({...order, from: undefined, file}))});

  function show(sent: ReviewSent, next: readonly CardRow[]): void {
    const content: CardContent = {says: sentLines(sent, another({tracked: sent.tracked}, "Changer…"))};
    if (sent.left.length) content.list = {title: "À reprendre dans Word", rows: sent.left.map(point => leftRow(point, host.openFile))};
    const {path} = sent;
    const here: CardRow[] = path ? [
      {label: "Ouvrir", run: () => host.openFile(path)},
      {label: onMac ? "Afficher dans le Finder" : "Afficher dans le dossier", run: () => void host.ask("show", {}, {method: "POST"}).catch(fail)},
    ] : [];
    card.open({...content, rows: [...here, ...next]});
  }

  const fail = (error: unknown): void => host.onError(error instanceof Error ? error.message : String(error));

  async function send(order: SendOrder): Promise<void> {
    try {
      const answer = await written(order);
      if (answer?.sent) await host.onSent();
      host.working();
      if (answer) tell(answer, order);
    } catch (error) {
      host.working();
      if ((error as {status?: number}).status !== 404) { fail(new Error(`Word non écrit : ${error instanceof Error ? error.message : String(error)}`)); return; }
      // Aucun Word d'où partir : il en faut un, une fois.
      card.open({says: [{text: (error as Error).message}],
        rows: [another(order, "Choisir un Word…", "Sa mise en page, ses figures et ses commentaires sont gardés.")]});
    }
  }

  /** Le Word écrit, ou ce qu'il faut trancher avant ; rien : le texte ouvert
   *  ne s'est pas enregistré. */
  async function written(order: SendOrder): Promise<SendAnswer | null> {
    host.working("Écriture…");
    if (!await host.saveSource()) return null;
    const query: Record<string, string> = {tracked: String(order.tracked)};
    if (order.from) query.from = order.from;
    if (order.file) query.name = order.file.name;
    if (order.asSaved) query.as_saved = "true";
    if (order.numbers) query.numbers = order.numbers;
    const answer = await host.ask("send", query, {method: "POST", headers: {"Content-Type": "application/octet-stream"},
      body: order.file ? await order.file.arrayBuffer() : null}) as SendAnswer;
    if (!answer.compile) return answer;
    host.working("Compilation…");
    return await host.compile() ? written({...order, numbers: "fresh"}) : answer;
  }

  function tell({sent, unsaved, between}: SendAnswer, order: SendOrder): void {
    if (sent) { show(sent, []); return; }
    if (unsaved) {
      const many = unsaved.length > 1;
      card.open({
        says: [{text: `${listed(unsaved.map(baseName))} ${many ? "ont" : "a"} des changements non enregistrés : ils manqueraient au Word.`}],
        rows: [...unsaved.map(path => ({label: `Ouvrir ${baseName(path)}`, run: () => host.openFile(path)})),
          {label: "Envoyer sans eux", run: () => void send({...order, asSaved: true})}],
      });
      return;
    }
    if (between) {
      card.open({says: [{text: "Partir de quel Word ?", title: true}], rows: [
        ...between.map(({id, name, why, said}) => ({
          label: name, hint: why === "text" ? "Le plus proche de ton texte" : `Le dernier commenté, ${shortDate(said)}`,
          run: () => void send({...order, from: id}),
        })),
        {...another(order, "Choisir un autre Word…"), apart: true},
      ]});
      return;
    }
    card.open({
      says: [{text: "Le document ne compile pas : les numéros des figures et des équations seraient ceux d’avant tes dernières retouches."}],
      rows: [{label: "Envoyer quand même", run: () => void send({...order, numbers: "old"})}],
    });
  }

  return {menu, show};
}

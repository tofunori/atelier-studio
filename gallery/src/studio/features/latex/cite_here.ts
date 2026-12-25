import type {StudioEditor} from "../../core/editor_contract.ts";

export interface CiteHereOptions {
  path: string;
  getEditor(): StudioEditor | null;
  isReading(): boolean;
  postToHost(payload: Record<string, unknown>): void;
  window: Window;
}

interface Request {type?: string; id?: string; items?: string[]; dirty?: string[]}

/** Réponse de `/cite/tex` : quoi poser, ou pourquoi rien n'a bougé. */
interface Answer {
  refused?: string;
  name?: string;
  edit?: {at: number; insert: string; shown: {start: number; end: number}};
}

const FLASH_MS = 2000;

/** Citer depuis la Bibliothèque de l'app : le serveur choisit la clé, la place et
 *  la commande ; la page pose le texte, dans son annulation à elle. */
export function createCiteHere(options: CiteHereOptions): {follow(editor: StudioEditor): void} {
  const {window: win} = options;
  // Tant que personne n'a écrit ni cliqué ici, le curseur ne dit rien.
  let placed = false;

  /** L'onglet peut être derrière la Bibliothèque : on ne défile qu'une fois à l'écran. */
  const whenShown = (element: Element, then: () => void): void => {
    const watch = new ResizeObserver(() => {
      if (!element.clientHeight) return;
      watch.disconnect();
      win.requestAnimationFrame(then);
    });
    watch.observe(element);
  };

  const pose = (editor: StudioEditor, {at, insert, shown}: NonNullable<Answer["edit"]>): void => {
    if (insert) editor.replaceRange(insert, editor.posFromIndex(at), editor.posFromIndex(at), "+cite");
    const from = editor.posFromIndex(shown.start), to = editor.posFromIndex(shown.end);
    editor.setCursor(to);
    const mark = editor.markText(from, to, {className: "cm-cite-flash"});
    // L'app donne le clavier à la page, avant ou après (WebKit garde sa taille à une page cachée,
    // qui se croit déjà montrée) : il va au texte.
    const toText = () => editor.focus();
    win.addEventListener("focus", toText);
    whenShown(editor.getWrapperElement(), () => {
      editor.refresh();
      editor.scrollIntoView({from, to}, 120);
      toText();
      win.setTimeout(() => { mark.clear(); win.removeEventListener("focus", toText); }, FLASH_MS);
    });
  };

  const cite = async ({items, dirty}: Request): Promise<Answer> => {
    const editor = options.getEditor();
    if (!editor || !placed || options.isReading()) return {refused: "place"};
    // Écrit pendant la réponse, le texte n'a plus la place demandée : on redemande.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const text = editor.getValue();
      const response = await win.fetch("/cite/tex", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({path: options.path, text, at: editor.indexFromPos(editor.getCursor("to")), items, dirty}),
      });
      const answer = await response.json() as Answer;
      if (!answer.edit) return {refused: answer.refused || "error", name: answer.name};
      if (editor.getValue() !== text) continue;
      pose(editor, answer.edit);
      return {};
    }
    return {refused: "busy"};
  };

  win.addEventListener("message", (event) => {
    if (event.source !== win.parent || win.parent === win) return;
    const request = event.data as Request | null;
    if (request?.type !== "atelier-cite" || !Array.isArray(request.items)) return;
    void cite(request).catch((): Answer => ({refused: "error"}))
      .then((answer) => options.postToHost({type: "atelier-cite-done", id: request.id, refused: answer.refused, name: answer.name}));
  });

  return {follow: (editor) => editor.getWrapperElement().addEventListener("focusin", () => { placed = true; })};
}

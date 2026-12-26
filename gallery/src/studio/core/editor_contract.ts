import type {CodeWords} from "./code_words";
import type {TextChange} from "./text_diff";

export interface StudioPosition {
  line: number;
  ch: number;
}

export interface StudioRange {
  from: StudioPosition;
  to: StudioPosition;
}

export interface StudioSelection extends StudioRange {
  anchor?: StudioPosition;
  head?: StudioPosition;
}

export interface StudioScrollInfo {
  left: number;
  top: number;
  height: number;
  width: number;
  clientHeight: number;
  clientWidth: number;
}

export interface StudioTextMarker {
  clear(): void;
  find(): StudioRange | undefined;
}

export interface StudioBookmark {
  clear(): void;
  find(): StudioPosition | undefined;
}

export type StudioEvent =
  | "change"
  | "changes"
  | "cursorActivity"
  | "focus"
  | "blur"
  | "gutterClick"
  | "scroll"
  /** La révision affichée, ou son passage courant, a changé. */
  | "review";

export interface StudioOutlineItem {
  level: number;
  title: string;
  line: number;
}

/** Un problème sur une ligne (à partir de 1). */
export interface StudioLineDiagnostic {
  line: number;
  message: string;
  severity?: "error" | "warning" | "info";
  /** Le mot en cause et sa colonne ; sans lui, seule la ligne est connue. */
  word?: string;
  from?: number;
  /** Ce qui le remplacerait ; vide, il est en trop. */
  fix?: string | null;
  /** `message` expliqué, et quoi faire. */
  text?: CodeWords;
  hint?: CodeWords;
}

/** Une rangée du texte et sa hauteur dans la fenêtre. */
export interface StudioPlace {
  position: StudioPosition;
  top: number;
}

/** Un texte tel qu'il était à un instant, suivi au fil des retouches. */
export interface StudioLineFollower {
  /** Ligne qu'avait alors cette ligne d'aujourd'hui. */
  then(line: number): number;
  /** Ligne qu'a aujourd'hui cette ligne d'alors. */
  now(line: number): number;
  /** Où est aujourd'hui cette place d'alors. */
  nowAt(place: StudioPosition): StudioPosition;
  /** Rien n'y a été retouché depuis, entre ces deux places d'aujourd'hui. */
  untouched(from: number, to: number): boolean;
  stop(): void;
}

export interface TextSpan {readonly from: number; readonly to: number}

/** Les clés du texte qui désignent autre chose (citations, renvois). La souris
 *  posée dessus montre ce qu'elles désignent ; ⌘ clic y va. */
export interface StudioLinks<Link extends TextSpan = TextSpan> {
  /** La clé à cette place de `text`, le texte autour de la souris ; `side` : la
   *  souris est avant (-1) ou après (1) cette place. */
  at(text: string, position: number, side: number): Link | null;
  /** Sa fiche, prête à montrer ; rien s'il n'y a rien à dire. */
  preview(link: Link): Promise<HTMLElement | null>;
  open(link: Link): void;
}

/** Un passage de la revue d'un .tex : ce qu'une autre vue doit en savoir
 *  (`cm6/passages.ts`). */
export interface ReviewedPassage extends TextChange {
  readonly kind: "changed" | "added" | "removed" | "moved" | "split" | "joined";
  readonly written: readonly TextSpan[];
  readonly lines: readonly TextSpan[];
  readonly retouches: ReadonlyArray<{readonly marks: readonly TextChange[]}>;
}

/** La révision qu'on relit : `base` est devenu `text`. */
export interface Revision {
  readonly text: string;
  readonly base: string;
  readonly passages: readonly ReviewedPassage[];
}

export interface StudioEditor {
  readonly hasNativeGhost: boolean;
  /** Moteur cm6 + grammaire LaTeX : plan et diagnostics par arbre syntaxique. */
  readonly hasSyntaxTree?: boolean;
  getOutline?(): StudioOutlineItem[] | null;
  setDiagnostics?(list: StudioLineDiagnostic[]): void;
  readonly hasNativeSelectionHighlight: boolean;
  readonly hasNativeMergeDiff?: boolean;
  getValue(): string;
  /** Texte accepté, dont seule la mise à l'écran attend la fin du glisser. */
  pendingValue?(): string | null;
  setValue(value: string): void;
  /** Une sélection est en cours à la souris : le texte ne doit pas bouger. */
  isSelecting?(): boolean;
  /** Suit les lignes à partir du texte de cet instant. */
  followLines?(): StudioLineFollower;
  /** La révision affichée, le même objet tant qu'elle ne change pas ; null hors
   *  de la revue d'un .tex. */
  getReview?(): Revision | null;
  /** Rang du passage courant ; −1 : aucun. */
  currentPassage?(): number;
  /** Le titre sous lequel se trouve cette place d'un .tex, l'ouvert ou un autre. */
  titleAt?(text: string, position: number): {number: string; title: string} | null;
  setLinks?(links: StudioLinks): void;
  getSelection(): string;
  getCursor(which?: "from" | "to" | "anchor" | "head"): StudioPosition;
  setCursor(position: StudioPosition): void;
  setSelection(anchor: StudioPosition, head?: StudioPosition): void;
  replaceRange(text: string, from: StudioPosition, to?: StudioPosition, origin?: string): void;
  getLine(line: number): string;
  lineCount(): number;
  getRange(from: StudioPosition, to: StudioPosition): string;
  posFromIndex(index: number): StudioPosition;
  indexFromPos(position: StudioPosition): number;
  markText(from: StudioPosition, to: StudioPosition, options?: Record<string, unknown>): StudioTextMarker;
  setBookmark(position: StudioPosition, options?: Record<string, unknown>): StudioBookmark;
  /** Marques posées et retirées pendant `work` : une seule mise à jour de l'écran. */
  marksTogether?<T>(work: () => T): T;
  operation<T>(callback: () => T): T;
  scrollIntoView(target: StudioPosition | StudioRange, margin?: number): void;
  scrollTo(left: number | null, top: number | null): void;
  getScrollInfo(): StudioScrollInfo;
  getViewportAnchor(): StudioPosition;
  /** Change la page (largeur, habillage…) sans déplacer la ligne qu'on lit. */
  holdPlace?(change: () => void): void;
  /** Où l'on lit : la rangée du curseur si elle se voit, sinon celle du milieu.
   *  Rien quand l'éditeur n'est pas à l'écran. */
  getPlace?(): StudioPlace | null;
  /** Met cette rangée à cette hauteur, sans toucher au curseur. */
  showPlace?(place: StudioPlace): void;
  getWrapperElement(): HTMLElement;
  focus(): void;
  refresh(): void;
  on(event: StudioEvent, callback: (...args: unknown[]) => void): void;
  off(event: StudioEvent, callback: (...args: unknown[]) => void): void;
  setOption(name: string, value: unknown): void;
  getOption(name: string): unknown;
  execCommand(command: string): void;
}

export interface StudioEditorOptions {
  parent: HTMLElement;
  value?: string;
  ext?: string;
  wrap?: boolean;
  readOnly?: boolean;
  defaultEngine?: "cm5" | "cm6";
  aiEnabled?: boolean | (() => boolean);
  onGhostState?: (state: unknown) => void;
  cm5Options?: Record<string, unknown>;
}

export interface StudioEditorFactory {
  resolveEngine(search: string, storage: Pick<Storage, "getItem"> | null, defaultEngine?: string): "cm5" | "cm6";
  createEditor(options: StudioEditorOptions): StudioEditor;
}

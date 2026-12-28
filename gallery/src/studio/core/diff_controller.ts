import type {StudioEditor} from "./editor_contract";
import type {ReviewHistory} from "./review_authors";
import type {createReviewList} from "./review_list";
import {VersionJournal} from "./version_journal";

export interface StudioDiffJournal {
  push(before: string, after: string, metadata?: Record<string, unknown>): unknown;
  isShown(): boolean;
  isBusy(): boolean;
  /** Va à ce passage de la comparaison ouverte, comme ‹ et ›. */
  showPassage?(rank: number): void;
  /** Le texte du document, même quand l'éditeur en montre une vieille version ;
   *  `null` sans éditeur. */
  documentText(): string | null;
}

export interface StudioDiffFactoryOptions {
  individualReview?: boolean;
  getCm(): StudioEditor | null;
  path: string | null;
  notify(message: string): void;
  els: {
    group: HTMLElement | null;
    tag: HTMLElement | null;
    prev: HTMLElement | null;
    next: HTMLElement | null;
    restore: HTMLElement | null;
  };
  restoreText(text: string): Promise<boolean>;
  /** Journal vide des versions du document : la fabrique le remplit et le fait
   *  garder par le serveur. */
  createJournal(): VersionJournal;
  /** Texte du fichier sur le disque ; `null` tant qu'il n'est pas lu. Le tampon
   *  peut porter un brouillon pas encore enregistré. */
  getSaved?(): string | null;
  isDirty?(): boolean;
  /** Marques du diff en termes de source, pour les vues sans éditeur. */
  /** `at` : place de la marque dans `text`, le texte comparé. */
  onMarks?(marks: ReadonlyArray<{kind: string; line: number; at: number; text: string}>, text: string): void;
  /** Navigation entre changements (⌥↓/⌥↑) — true = la vue visible a pris le
   *  changement en charge, l'éditeur masqué ne défile pas. */
  onNavigate?(line: number, index: number, total: number): boolean;
  /** On va à ce passage : l'éditeur le montre, une autre vue peut suivre. */
  onShow?(rank: number): void;
  /** Lignes que montre la vue qui remplace l'éditeur ; null quand on le voit. */
  shownLines?(): {from: number; to: number} | null;
  /** Le texte sans ce que l'agent y a fait : la revue s'y compare. */
  textWithoutAgent?(history: ReviewHistory): string;
  /** La liste des passages par section ; sans elle, la barre ne fait que les compter. */
  reviewList?: typeof createReviewList;
}

export interface StudioDiffControllerOptions {
  individualReview?: boolean;
  factory(options: StudioDiffFactoryOptions): StudioDiffJournal;
  getEditor(): StudioEditor | null;
  path: string | null;
  notify(message: string): void;
  restoreText(text: string): Promise<boolean>;
  getSaved?(): string | null;
  isDirty?(): boolean;
  /** `at` : place de la marque dans `text`, le texte comparé. */
  onMarks?(marks: ReadonlyArray<{kind: string; line: number; at: number; text: string}>, text: string): void;
  onNavigate?(line: number, index: number, total: number): boolean;
  onShow?(rank: number): void;
  shownLines?(): {from: number; to: number} | null;
  textWithoutAgent?(history: ReviewHistory): string;
  reviewList?: typeof createReviewList;
  enableSelectionQuote?: boolean;
  hideEmbeddedIdentity?: boolean;
  postToHost?(message: unknown): void;
  requestQuote?(text: string): Promise<string | null>;
  /** Mode Diff, embarqué : laisse la surface composer la capsule de sélection
   *  (mêmes actions qu'hors Diff — ajouter, annoter, Quick Ask) au lieu du
   *  seul bouton « Add to chat ». `send` déclenche la citation vers le chat. */
  buildQuotePill?(host: HTMLElement, send: () => void): void;
  document?: Document;
  window?: Window;
}

export interface StudioDiffController extends StudioDiffJournal {
  destroy(): void;
}

export function createStudioDiffController(options: StudioDiffControllerOptions): StudioDiffController {
  const doc = options.document || document;
  const win = options.window || window;
  // Un message vide retire celui du diff, jamais celui qu'un autre a affiché
  // depuis (une sauvegarde refusée, par exemple).
  let said = "";
  const notify = (message: string): void => {
    if (message || doc.getElementById("state")?.textContent === said) options.notify(message);
    said = message;
  };
  const journal = options.factory({
    getCm: options.getEditor,
    individualReview: options.individualReview,
    path: options.path,
    notify,
    els: {
      group: doc.getElementById("diffGrp"),
      tag: doc.getElementById("diffTag"),
      prev: doc.getElementById("diffPrev"),
      next: doc.getElementById("diffNext"),
      restore: doc.getElementById("diffRestore"),
    },
    restoreText: options.restoreText,
    createJournal: () => new VersionJournal(),
    getSaved: options.getSaved,
    isDirty: options.isDirty,
    onMarks: options.onMarks,
    onNavigate: options.onNavigate,
    onShow: options.onShow,
    shownLines: options.shownLines,
    textWithoutAgent: options.textWithoutAgent,
    reviewList: options.reviewList,
  });
  let quotePill: HTMLButtonElement | null = null;
  let selectedText = "";
  let bindTimer: number | null = null;
  let boundHost: HTMLElement | null = null;
  const requestQuote = options.requestQuote || (async (text: string): Promise<string | null> => {
    const response = await win.fetch("/quote", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({
        rel: options.path,
        page: "",
        text,
        comment: "",
        direct: true,
        embed: true,
      }),
    });
    const result = await response.json() as {message?: string};
    return result.message || null;
  });
  const updateQuotePill = (): void => {
    if (!quotePill) return;
    win.setTimeout(() => {
      const selection = win.getSelection();
      const text = selection ? String(selection).trim() : "";
      if (!text || !selection?.rangeCount) {
        quotePill!.style.display = "none";
        selectedText = "";
        return;
      }
      selectedText = text;
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      quotePill!.style.left = `${Math.max(8, rect.left + rect.width / 2 - 55)}px`;
      quotePill!.style.top = `${Math.max(8, rect.top - 42)}px`;
      quotePill!.style.display = options.buildQuotePill ? "flex" : "block";
    }, 0);
  };
  const onHostMouseUp = (): void => { if (journal.isShown()) updateQuotePill(); };
  const bindSelection = (): void => {
    const host = options.getEditor()?.getWrapperElement();
    if (!host) {
      bindTimer = win.setTimeout(bindSelection, 300);
      return;
    }
    boundHost = host;
    host.addEventListener("mouseup", onHostMouseUp);
  };
  if (options.enableSelectionQuote && win.self !== win.top) {
    if (options.hideEmbeddedIdentity) {
      const identity = doc.getElementById("fileIdentity");
      if (identity) identity.style.display = "none";
    }
    const sendQuote = (): void => {
      if (!selectedText) return;
      void requestQuote(selectedText).then((message) => {
        if (message) options.postToHost?.({type: "atelier-add-to-chat", text: message});
      }).catch(() => undefined);
      quotePill!.style.display = "none";
      win.getSelection()?.removeAllRanges();
    };
    if (options.buildQuotePill) {
      // La surface fournit la capsule complète (Thierry 2026-09-11 : en mode
      // Diff, seule la citation apparaissait — ni Annoter ni Quick Ask).
      const host = doc.createElement("div");
      host.style.cssText = "position:fixed;z-index:9999;display:none";
      doc.body.appendChild(host);
      options.buildQuotePill(host, sendQuote);
      host.addEventListener("mousedown", (event) => { event.preventDefault(); event.stopPropagation(); });
      quotePill = host as unknown as HTMLButtonElement;
    } else {
      quotePill = doc.createElement("button");
      quotePill.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true" style="vertical-align:-3px"><path d="M14 8c0 3-2.7 5.5-6 5.5-.8 0-1.5-.1-2.2-.4L2 14l1.1-2.9C2.4 10.2 2 9.1 2 8c0-3 2.7-5.5 6-5.5S14 5 14 8Z"/></svg>&nbsp; Ajouter au chat';
      // EDIT-14 : capsule au système (surface élevée sans bordure, 12 px, en français).
      quotePill.style.cssText = "position:fixed;z-index:300;display:none;height:32px;box-sizing:border-box;padding:0 12px;border:0;border-radius:999px;background:var(--surface-overlay,var(--card2,#2c313a));color:var(--text-primary,var(--txt,#dadee3));font:400 12px/32px var(--ui-font);white-space:nowrap;cursor:pointer;box-shadow:var(--elevation-overlay,var(--elev,0 4px 16px rgba(0,0,0,.25)))";
      doc.body.appendChild(quotePill);
      quotePill.addEventListener("mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        sendQuote();
      });
    }
    bindSelection();
  }
  return {
    push: journal.push.bind(journal),
    isShown: journal.isShown.bind(journal),
    isBusy: journal.isBusy.bind(journal),
    showPassage: rank => journal.showPassage?.(rank),
    documentText: journal.documentText.bind(journal),
    destroy: () => {
      if (bindTimer !== null) win.clearTimeout(bindTimer);
      boundHost?.removeEventListener("mouseup", onHostMouseUp);
      quotePill?.remove();
      quotePill = null;
    },
  };
}

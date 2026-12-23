import { useEffect, useRef } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView, drawSelection, lineNumbers } from "@codemirror/view";
import { MergeView, unifiedMergeView } from "@codemirror/merge";
import { codeHighlight } from "../lib/codeHighlight";
import { t } from "../lib/i18n";
import "./AtelierDiffView.css";

export type AtelierDiffLayout = "unified" | "split";

export type AtelierDiffViewProps = {
  before: string;
  after: string;
  path?: string;
  layout?: AtelierDiffLayout;
  wrap?: boolean;
  compact?: boolean;
  className?: string;
};

/** Un fichier entièrement neuf ou supprimé n'a rien à surligner mot à mot :
 * le fond de ses lignes le dit déjà. */
const mergeOptions = (before: string, after: string) => ({
  highlightChanges: Boolean(before && after),
  gutter: true,
  collapseUnchanged: { margin: 3, minSize: 8 },
  diffConfig: { scanLimit: 1000, timeout: 250 },
});

function diffTheme(compact: boolean) {
  return EditorView.theme({
    "&": {
      height: "100%",
      color: "var(--text-primary)",
      backgroundColor: "var(--bg)",
    },
    ".cm-scroller": {
      fontFamily: "var(--code-font, ui-monospace, 'SF Mono', Menlo, Monaco, Consolas, monospace)",
      // Une taille et un interligne pour tous les diffs (SURF-17).
      fontSize: "var(--fs-s)",
      lineHeight: "1.5",
      overflow: "auto",
    },
    ".cm-content": { padding: compact ? "5px 0 10px" : "8px 0 18px" },
    ".cm-line": { padding: "0 12px 0 8px" },
    "&.cm-focused": { outline: "none" },
    ".cm-gutters": {
      color: "var(--text-muted)",
      backgroundColor: "var(--bg)",
      borderRight: "0",
    },
    ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "color-mix(in srgb, var(--text-primary) 3%, transparent)" },
    // Rouge et vert du thème (SURF-17). `background` et non `backgroundColor`
    // sur le texte changé : la bibliothèque y dessine un soulignement en dégradé.
    "&.cm-merge-a .cm-changedLine, .cm-deletedChunk": { backgroundColor: "color-mix(in srgb, var(--status-error) 14%, transparent)" },
    "&.cm-merge-b .cm-changedLine, .cm-inlineChangedLine": { backgroundColor: "color-mix(in srgb, var(--status-success) 14%, transparent)" },
    "&.cm-merge-a .cm-changedText, .cm-deletedChunk .cm-deletedText": { background: "color-mix(in srgb, var(--status-error) 28%, transparent)" },
    "&.cm-merge-b .cm-changedText": { background: "color-mix(in srgb, var(--status-success) 28%, transparent)" },
    "&.cm-merge-a .cm-changedLineGutter, .cm-deletedLineGutter": { background: "color-mix(in srgb, var(--status-error) 60%, transparent)" },
    "&.cm-merge-b .cm-changedLineGutter, .cm-inlineChangedLineGutter": { background: "color-mix(in srgb, var(--status-success) 60%, transparent)" },
    ".cm-collapsedLines": {
      padding: "4px 12px",
      background: "var(--surface-hover)",
      color: "var(--text-muted)",
      fontFamily: "var(--ui-font)",
      fontVariantNumeric: "tabular-nums",
    },
    ".cm-collapsedLines:hover": { color: "var(--text-secondary)" },
    ".cm-collapsedLines:before, .cm-collapsedLines:after": { content: "none" },
  }, { dark: document.documentElement.dataset.theme !== "light" });
}

function extensions(wrap: boolean, compact: boolean, path?: string, texts?: { before: string; after: string }) {
  const result = [
    lineNumbers(),
    drawSelection(),
    diffTheme(compact),
    EditorState.readOnly.of(true),
    EditorState.phrases.of({ "$ unchanged lines": t("diff.unchanged-lines") }),
    EditorView.editable.of(false),
    codeHighlight(path),
  ];
  if (wrap) result.push(EditorView.lineWrapping);
  if (texts) result.push(unifiedMergeView({
    original: texts.before,
    ...mergeOptions(texts.before, texts.after),
    syntaxHighlightDeletions: true,
    allowInlineDiffs: true,
    mergeControls: false,
  }));
  return result;
}

export default function AtelierDiffView({
  before,
  after,
  path,
  layout = "unified",
  wrap = true,
  compact = false,
  className = "",
}: AtelierDiffViewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let instance: EditorView | MergeView;
    if (layout === "split") {
      instance = new MergeView({
        parent: host,
        a: { doc: before, extensions: extensions(wrap, compact, path) },
        b: { doc: after, extensions: extensions(wrap, compact, path) },
        ...mergeOptions(before, after),
      });
    } else {
      instance = new EditorView({
        parent: host,
        state: EditorState.create({ doc: after, extensions: extensions(wrap, compact, path, { before, after }) }),
      });
    }
    return () => instance.destroy();
  }, [after, before, compact, layout, path, wrap]);

  return (
    <div
      ref={hostRef}
      className={`atelier-diff-view${compact ? " is-compact" : ""}${className ? ` ${className}` : ""}`}
      data-layout={layout}
      aria-label={path ? `Diff ${path}` : "Diff"}
    />
  );
}

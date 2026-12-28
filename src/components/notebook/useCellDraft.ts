import { useCallback, useRef, useState, type SetStateAction } from "react";
import { t } from "../../lib/i18n";
import { notebookCommand, type NotebookSnapshot, type UiCell } from "../../lib/notebook";
import { showError, showSuccess } from "../ui/toast";

/** Tant qu'on n'a rien tapé, l'éditeur suit la cellule du cahier. Après la
 * première frappe, conserver aussi la version d'où le texte est parti. */
type EditingCell = { cellId: string; typed?: { source: string; base: string } };

export function useCellDraft(
  path: string, projectRoot: string, snapshot: NotebookSnapshot | null,
  setSnapshot: (snapshot: NotebookSnapshot) => void, clearCompletions: (empty: null) => void,
) {
  const [editing, display] = useState<EditingCell | null>(null);
  const [saving, setSaving] = useState(false);
  const current = useRef<EditingCell | null>(null);
  const pending = useRef<Promise<boolean> | null>(null);
  const running = useRef<EditingCell | null>(null);
  const writing = useRef(false);

  // Les événements du noyau et les réponses WebSocket peuvent se suivre
  // avant le prochain rendu React. Ils doivent voir la même édition.
  const setEditing = useCallback((action: SetStateAction<EditingCell | null>) => {
    const next = typeof action === "function" ? action(current.current) : action;
    current.current = next;
    display(next);
    if (!next?.typed || next.cellId !== running.current?.cellId) running.current = null;
  }, []);
  const original = snapshot?.cells.find(c => c.id === editing?.cellId)?.source ?? "";
  const draftSource = editing?.typed?.source ?? original;
  const typeInCell = useCallback((source: string) => {
    const open = current.current;
    if (!open) return;
    const base = open.typed?.base ?? original;
    // Même un retour au texte initial peut être une nouvelle modification
    // si le serveur est en train de le remplacer.
    const clean = source === base && !pending.current && !running.current;
    setEditing({ cellId: open.cellId, typed: clean ? undefined : { source, base } });
  }, [original, setEditing]);

  const accept = useCallback((sent: EditingCell) => {
    const open = current.current;
    if (open === sent) {
      setEditing(null);
      return true;
    }
    if (open?.typed && open.cellId === sent.cellId && sent.typed) {
      const source = open.typed.source, base = sent.typed.source;
      setEditing({ cellId: open.cellId, typed: source === base ? undefined : { source, base } });
    }
    return false;
  }, [setEditing]);

  const commitActiveEdit = useCallback((): Promise<boolean> => {
    if (pending.current) return pending.current;
    const sent = current.current;
    if (!sent) return Promise.resolve(true);
    clearCompletions(null);
    if (!sent.typed) return Promise.resolve(accept(sent));
    const { cellId, typed } = sent;
    // Ne pas démonter l'éditeur, ni lever la garde de fermeture, avant le
    // retour du texte envoyé. Un refus ne doit jamais déclencher save.
    const commit = notebookCommand<{ snapshot: NotebookSnapshot }>("updateCell", {
      path, projectRoot, cellId, ...typed,
    }).then(({ snapshot: next }) => {
      if (!next.cells.some(c => c.id === cellId && c.source === typed.source)) {
        throw new Error(t("notebook.refused"));
      }
      setSnapshot(next);
      return accept(sent);
    }).catch((error: Error) => {
      void showError(error.message);
      return false;
    }).finally(() => { pending.current = null; });
    pending.current = commit;
    return commit;
  }, [accept, clearCompletions, path, projectRoot, setSnapshot]);

  const handleSave = useCallback(async (force = false) => {
    if (writing.current) return;
    writing.current = true;
    setSaving(true);
    try {
      if (!await commitActiveEdit()) return;
      const { snapshot: next } = await notebookCommand<{ snapshot: NotebookSnapshot }>("save", {
        path, projectRoot, ...(force && { force: true }),
      });
      setSnapshot(next);
      if (next.diskChanged) void showError(t("notebook.save-conflict"));
      else if (!next.unsaved && !current.current?.typed) void showSuccess(t("notebook.saved"));
    } catch (error) {
      void showError((error as Error).message);
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }, [commitActiveEdit, path, projectRoot, setSnapshot]);

  // « started » confirme la mise en file. Seule la cellule publiée par le
  // moteur confirme que le texte a survécu au démarrage du noyau.
  const runCell = useCallback(async (cellId: string) => {
    const sent = current.current?.cellId === cellId ? current.current : null;
    if (sent) {
      clearCompletions(null);
      if (sent.typed) running.current = sent;
      else setEditing(null);
    }
    try {
      await notebookCommand("runCell", { path, projectRoot, cellId, ...sent?.typed });
    } catch (error) {
      if (running.current === sent) running.current = null;
      void showError((error as Error).message);
    }
  }, [clearCompletions, path, projectRoot, setEditing]);

  const onRunUpdate = useCallback((cell: UiCell | null) => {
    const sent = running.current;
    if (!cell) running.current = null;
    else if (sent && sent.cellId === cell.id && sent.typed?.source === cell.source) {
      running.current = null;
      accept(sent);
    }
  }, [accept]);

  return { editing, setEditing, draftSource, typeInCell, saving, commitActiveEdit, handleSave, runCell, onRunUpdate };
}

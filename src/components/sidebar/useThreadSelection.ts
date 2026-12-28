// Sélection de plusieurs chats (Maj, ⌘ ou Ctrl), pour les supprimer ensemble.
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { confirm } from "@tauri-apps/plugin-dialog";
import { t } from "../../lib/i18n";
import { showError } from "../ui/toast";

type Selection = { ids: ReadonlySet<string>; anchor: string | null };
const NONE: Selection = { ids: new Set(), anchor: null };

export function useThreadSelection(p: {
  /** chats à l'écran, dans l'ordre */
  visibleIds: readonly string[];
  /** projet et vue ouverts : en changer vide la sélection */
  context: string;
  onDelete: (id: string) => void;
}) {
  const [{ ids, anchor }, setSelection] = useState(NONE);
  const visible = useMemo(() => new Set(p.visibleIds), [p.visibleIds]);

  // Seuls les chats encore à l'écran peuvent rester sélectionnés. La sélection
  // se réduit avant l'affichage : une confirmation en attente ne vise jamais
  // un chat masqué, même s'il revient aussitôt.
  const [context, setContext] = useState(p.context);
  if (context !== p.context) {
    setContext(p.context);
    if (ids.size) setSelection(NONE);
  } else if ([...ids].some((id) => !visible.has(id))) {
    setSelection({ ids: new Set([...ids].filter((id) => visible.has(id))), anchor: null });
  }

  // La boîte native peut répondre après coup. Son accord ne vaut que pour la
  // sélection qui l'a ouverte.
  const asking = useRef<{ cancelled: boolean } | null>(null);
  useLayoutEffect(() => () => { if (asking.current) asking.current.cancelled = true; }, [ids, p.context]);

  /** Vrai si le clic a servi à sélectionner, et ne doit donc pas ouvrir. */
  function select(event: MouseEvent, id: string): boolean {
    if (event.shiftKey) {
      const from = p.visibleIds.indexOf(anchor && visible.has(anchor) ? anchor : id);
      const to = p.visibleIds.indexOf(id);
      const range = p.visibleIds.slice(Math.min(from, to), Math.max(from, to) + 1);
      setSelection({ ids: new Set([...ids, ...range]), anchor: p.visibleIds[from] ?? id });
    } else if (event.metaKey || event.ctrlKey) {
      const next = new Set(ids);
      if (!next.delete(id)) next.add(id);
      setSelection({ ids: next, anchor: id });
    } else {
      setSelection({ ids: NONE.ids, anchor: id });
      return false;
    }
    event.preventDefault();
    return true;
  }

  /** Supprime le chat visé, ou toute la sélection s'il en fait partie. */
  async function remove(id: string) {
    if (asking.current) return;
    const targets = ids.has(id) ? [...ids] : [id];
    if (targets.length > 1) {
      const request = { cancelled: false };
      asking.current = request;
      try {
        const accepted = await confirm(t("sidebar.delete-many-confirm", { count: targets.length }), { kind: "warning" });
        if (accepted !== true || request.cancelled) return;
      } catch {
        void showError(t("sidebar.delete-confirm-failed"));
        return;
      } finally {
        asking.current = null;
      }
    }
    targets.forEach((target) => p.onDelete(target));
    setSelection(NONE);
  }

  /** La touche Suppr appartient à une rangée sélectionnée qui a le focus,
   *  jamais à la colonne entière (champ, menu, autre panneau). */
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!ids.size || event.defaultPrevented || event.nativeEvent.isComposing) return;
    const target = event.target;
    // un menu ouvert vit ailleurs dans la page, mais ses touches passent ici
    if (!(target instanceof HTMLElement) || !event.currentTarget.contains(target)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      setSelection(NONE);
      return;
    }
    if (event.key !== "Delete" && event.key !== "Backspace") return;
    if (!target.matches("[data-selected] > .side-chat")) return;
    event.preventDefault();
    if (!event.repeat) void remove([...ids][0]);
  }

  return { ids, select, remove, onKeyDown };
}

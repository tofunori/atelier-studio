// Réordonner les conteneurs de la liste virtuelle détache puis réinsère
// parfois la même rangée. Le navigateur réduit alors la sélection à son
// ancien parent, même si les deux nœuds de texte sont restés intacts.
export function rememberPassage(host: HTMLElement, selection: Selection | null) {
  if (!selection || selection.isCollapsed) return null;
  const {anchorNode: anchor, anchorOffset, focusNode: focus, focusOffset} = selection;
  if (!(anchor instanceof Text && focus instanceof Text && host.contains(anchor) && host.contains(focus))) return null;
  const start = anchor.data, end = focus.data;
  return {
    // Le MutationObserver intervient avant selectionchange. Ne jamais
    // recréer un passage supprimé, réécrit ou désélectionné à la main.
    restore(list: HTMLElement | null, records: MutationRecord[]) {
      if (!list || !records.some(record => record.target === list && record.removedNodes.length)) return;
      const current = host.ownerDocument.getSelection();
      if (!current?.isCollapsed || current.anchorNode !== list) return;
      if (!list.contains(anchor) || !list.contains(focus) || anchor.data !== start || focus.data !== end) return;
      for (const record of records) {
        if (record.target !== list) continue;
        for (const node of record.removedNodes) {
          if (node.contains(anchor) && node.contains(focus)) {
            current.setBaseAndExtent(anchor, anchorOffset, focus, focusOffset);
            return;
          }
        }
      }
    },
  };
}

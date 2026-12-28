import { useEffect, useState } from "react";

const KEY = "atelier-studio.side-open";

function stored(): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, boolean> : {};
  } catch {
    return {};
  }
}

/** Groupes dépliés, gardés d'une session à l'autre. Celui du travail en cours
 *  se déplie quand ce travail change ; rien ne se replie tout seul. */
export function useSideGroups(current: string | null, activeId: string | null) {
  const [open, setOpen] = useState(stored);
  const [more, setMore] = useState<ReadonlySet<string>>(() => new Set());
  const work = `${current}|${activeId}`;
  const [shown, setShown] = useState("");
  if (shown !== work) {
    setShown(work);
    if (current && !open[current]) setOpen({ ...open, [current]: true });
  }
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(open)); }, [open]);

  return {
    open,
    more,
    setGroup: (key: string, next: boolean) => setOpen((all) => ({ ...all, [key]: next })),
    toggleMore: (key: string) => setMore((all) => {
      const next = new Set(all);
      if (!next.delete(key)) next.add(key);
      return next;
    }),
  };
}

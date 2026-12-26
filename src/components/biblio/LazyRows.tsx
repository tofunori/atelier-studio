// Une longue liste dont seules les rangées proches de l'écran sont montées.
// Leur hauteur est devinée, puis mesurée ; la rangée en haut de l'écran garde
// sa place quand une mesure, une largeur ou des données changent autour d'elle.
import { useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type HTMLAttributes, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";

export type LazyRowsHandle = {
  frame: () => HTMLDivElement | null;
  reveal: (index: number) => void;
  /** La première rangée entière à l'écran. */
  first: () => number;
};

/** Marge en haut et en bas de la liste. */
const PAD = 8;
/** Montées d'avance, au-dessus et au-dessous de l'écran, et par groupes. */
const BEYOND = 300;
const GROUP = 4;

// Fermer la surface ne perd ni les mesures ni la place.
const heights = new Map<string, number>();
const screen = { width: 0, height: 900 };
const kept = { where: "", key: "", index: 0, within: 0 };

/** Le dernier rang dont le haut est à `y` ou plus haut. */
export function indexAt(tops: ArrayLike<number>, y: number): number {
  let low = 0;
  let high = tops.length - 2;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (tops[middle] <= y) low = middle;
    else high = middle - 1;
  }
  return Math.max(0, low);
}

export function LazyRows<R extends { key: string }>({ rows, where, guess, render, handle, ...frameProps }: {
  rows: readonly R[];
  /** Quand il change, la liste repart du haut. */
  where: string;
  /** La hauteur probable d'une rangée jamais montée, dans cette largeur. */
  guess: (row: R, width: number) => number;
  render: (row: R, index: number) => ReactNode;
  handle: Ref<LazyRowsHandle>;
} & HTMLAttributes<HTMLDivElement>) {
  const frame = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // `tops[i]` : le haut de la rangée i ; la dernière case, le bas de la liste.
  // La fenêtre montée n'a besoin que de l'identité de cette liste. Conserver
  // rows dans son état retenait toute une ancienne révision jusqu'au défilement.
  const { tops, version } = useMemo(() => ({ tops: new Float64Array(rows.length + 1), version: Symbol() }), [rows]);
  const layOut = useCallback(() => {
    tops[0] = PAD;
    rows.forEach((row, i) => { tops[i + 1] = tops[i] + (heights.get(row.key) ?? guess(row, screen.width)); });
  }, [rows, tops, guess]);
  useMemo(layOut, [layOut]);

  const keptTop = () => {
    if (kept.where !== where || !kept.key) return 0;
    const same = rows.findIndex(({ key }) => key === kept.key);
    return tops[same < 0 ? Math.min(kept.index, rows.length - 1) : same] + kept.within;
  };
  const around = (top: number) => {
    const from = indexAt(tops, top - BEYOND);
    const to = indexAt(tops, top + screen.height + BEYOND) + 1;
    return { version, from: from - (from % GROUP), to: Math.min(rows.length, Math.ceil(to / GROUP) * GROUP) };
  };
  const [mounted, setMounted] = useState(() => around(keptTop()));
  const { from, to } = mounted.version === version ? mounted : around(keptTop());

  /** Mesure ce qui est monté, et remet en place la rangée du haut. */
  const settle = () => {
    const box = frame.current!;
    if (!box.clientHeight) return;
    let changed = box.clientWidth !== screen.width;
    if (changed) heights.clear();
    screen.width = box.clientWidth;
    screen.height = box.clientHeight;
    const cells = [...content.current!.children] as HTMLElement[];
    const measured = cells.map((cell) => cell.getBoundingClientRect().height);
    measured.forEach((height, i) => {
      const { key } = rows[from + i];
      changed ||= heights.get(key) !== height;
      heights.set(key, height);
    });
    if (changed) {
      layOut();
      cells.forEach((cell, i) => { cell.style.top = `${tops[from + i]}px`; });
      content.current!.style.height = `${tops[rows.length] + PAD}px`;
    }
    if (kept.where !== where) Object.assign(kept, { where, key: "" });
    const top = keptTop();
    if (Math.abs(box.scrollTop - top) >= 1) box.scrollTop = top;
  };
  useLayoutEffect(settle, [rows, where, from, to]); // eslint-disable-line react-hooks/exhaustive-deps

  const follow = () => {
    const box = frame.current!;
    if (!box.clientHeight) return;
    const top = box.scrollTop;
    const index = indexAt(tops, top);
    Object.assign(kept, { key: top > 0 ? rows[index]?.key ?? "" : "", index, within: top - tops[index] });
    const next = around(top);
    // Dans l'image même du défilement, sinon elle montrerait un vide.
    if (next.from !== from || next.to !== to) flushSync(() => setMounted(next));
  };

  const latest = useRef({ settle, follow });
  useLayoutEffect(() => { latest.current = { settle, follow }; });
  useLayoutEffect(() => {
    const watch = new ResizeObserver(() => {
      latest.current.settle();
      latest.current.follow();
    });
    watch.observe(frame.current!);
    return () => watch.disconnect();
  }, []);

  useImperativeHandle(handle, () => ({
    frame: () => frame.current,
    reveal(index) {
      const box = frame.current!;
      // Deux fois : la première monte la rangée, la seconde connaît sa hauteur.
      for (let pass = 0; pass < 2; pass++) {
        if (tops[index] < box.scrollTop + PAD) box.scrollTop = index > 1 ? tops[index] - PAD : 0;
        else if (tops[index + 1] > box.scrollTop + box.clientHeight - PAD) box.scrollTop = tops[index + 1] + PAD - box.clientHeight;
        else return;
        latest.current.follow();
      }
    },
    first() {
      const top = frame.current!.scrollTop;
      const index = indexAt(tops, top);
      return tops[index] < top ? index + 1 : index;
    },
  }), [tops]);

  return (
    <div ref={frame} onScroll={follow} {...frameProps}>
      <div ref={content} role="presentation" style={{ height: tops[rows.length] + PAD }}>
        {rows.slice(from, to).map((row, i) => (
          <div key={row.key} role="presentation" className="biblio-cell" style={{ top: tops[from + i] }}>{render(row, from + i)}</div>
        ))}
      </div>
    </div>
  );
}

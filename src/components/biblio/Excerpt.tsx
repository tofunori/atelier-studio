// Un texte long, coupé à la dernière ligne montrée, là où « Lire la suite »
// finit la ligne. La coupe se mesure : -webkit-line-clamp ne sait pas laisser
// la place d'un bouton.
import { useLayoutEffect, useRef, useState } from "react";
import { RowButton } from "../ui/RowButton";
import { strings } from "./biblioModel";
import { Inline, plainText } from "./Inline";

const LINE = 18;

/** Le nombre de mots qui tiennent, ou `null` si tout tient. */
function wordsThatFit(box: HTMLElement, text: string, lines: number): number | null {
  const probe = box.cloneNode() as HTMLElement;
  probe.classList.add("is-cut", "is-probe");
  probe.style.width = `${box.clientWidth}px`;
  const body = document.createElement("span");
  const button = document.createElement("span");
  button.className = "biblio-link";
  body.textContent = plainText(text);
  probe.append(body);
  box.parentElement!.append(probe);
  const fits = () => body.getBoundingClientRect().height <= lines * LINE + 1;
  let count: number | null = null;
  if (!fits()) {
    button.textContent = strings().readMore;
    probe.prepend(button);
    const words = text.split(" ");
    let low = 1;
    let high = words.length;
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      body.textContent = `${plainText(words.slice(0, middle).join(" "))}…`;
      if (fits()) low = middle; else high = middle;
    }
    count = low;
  }
  probe.remove();
  return count;
}

export function Excerpt({ text, lines }: { text: string; lines: 3 | 6 }) {
  const s = strings();
  const box = useRef<HTMLDivElement>(null);
  const [whole, setWhole] = useState(false);
  const [fit, setFit] = useState<number | null>(null);
  // Un attribut contient des espaces : la coupe tomberait dedans.
  const clean = text.replace(/<(\/?\w+)\s[^>]*>/g, "<$1>");
  useLayoutEffect(() => {
    const measure = () => { if (box.current?.clientWidth) setFit(wordsThatFit(box.current, clean, lines)); };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, [clean, lines]);
  const cut = fit !== null && !whole;
  return (
    <div ref={box} className={cut ? "biblio-excerpt-text is-cut" : "biblio-excerpt-text"} data-lines={lines}>
      {cut && <RowButton className="biblio-link" onClick={() => setWhole(true)}>{s.readMore}</RowButton>}
      <span><Inline text={cut ? `${clean.split(" ").slice(0, fit).join(" ").replace(/[\s,;:.]+$/, "")}…` : clean} /></span>
      {whole && fit !== null && <RowButton className="biblio-link" onClick={() => setWhole(false)}>{s.readLess}</RowButton>}
    </div>
  );
}

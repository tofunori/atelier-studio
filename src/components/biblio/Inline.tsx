// Un titre ou un résumé de Zotero : l'italique et les indices se voient, les
// balises jamais ; les mots cherchés ressortent.
import type { ReactNode } from "react";
import { frenchSpaces } from "../../lib/frenchSpaces";
import { highlight } from "./filter";
import type { Parts } from "./types";

const TAG = /<(\/?)(i|em|b|strong|sub|sup|sc|span)(?:\s[^>]*)?>/gi;

export const plainText = (text: string) => frenchSpaces(text.replace(TAG, ""));

export const Marked = ({ parts }: { parts: Parts }) => <>{parts.map(([text, hit], i) => (hit ? <b key={i}>{text}</b> : text))}</>;

const NONE: string[] = [];

export function Inline({ text, words = NONE }: { text: string; words?: readonly string[] }) {
  if (!words.length && !text.includes("<")) return <>{frenchSpaces(text)}</>;
  const out: ReactNode[] = [];
  let open: "i" | "sub" | "sup" | null = null;
  let from = 0;
  const push = (until: number) => {
    if (until === from) return;
    const Tag = open;
    const inside = <Marked key={from} parts={highlight(frenchSpaces(text.slice(from, until)), words)} />;
    out.push(Tag ? <Tag key={from}>{inside}</Tag> : inside);
  };
  for (const match of text.matchAll(TAG)) {
    push(match.index);
    from = match.index + match[0].length;
    const name = match[2].toLowerCase();
    if (match[1]) open = null;
    else if (name === "em" || name === "i") open = "i";
    else if (name === "sub" || name === "sup") open = name;
  }
  push(text.length);
  return <>{out}</>;
}

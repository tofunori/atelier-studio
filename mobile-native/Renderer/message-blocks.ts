/**
 * Cuts a message where Markdown surely starts a new block: a line at the
 * margin after an empty one, out of a list, of a fence and of a formula.
 * What reads across blocks (a link or a note defined further down, raw HTML)
 * stays in one piece.
 */
export function blocks(source: string): string[] {
  if (/^[\s>*+\-\d.)]*\[[^\]\n]+\]:|^ {0,3}<(?:script|pre|style|textarea|[!?])/im.test(source)
    || /^\s*(?:(?:[-*+]|\d{1,9}[.)])\s+|>\s?)+(?:`{3}|~{3}|\$\$)/m.test(source)) return [source];
  const found: string[] = [];
  let start = 0, at = 0, empty = false, list = false, fence: {mark: string; length: number} | null = null;
  for (const line of source.split('\n')) {
    const blank = !line.trim(), margin = !blank && !/^\s/.test(line);
    const item = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/.test(line);
    if (!fence && empty && margin && !(list && item)) {
      found.push(source.slice(start, at)); start = at; list = false;
    }
    const mark = line.match(/^ {0,3}(`{3,}|~{3,}|\${2,})(.*)$/);
    if (fence) {
      if (mark && mark[1][0] === fence.mark && mark[1].length >= fence.length && !mark[2].trim()) fence = null;
    } else if (mark && !mark[2].includes(mark[1][0])) fence = {mark: mark[1][0], length: mark[1].length};
    else if (mark && mark[1][0] === '~') fence = {mark: '~', length: mark[1].length};
    if (!fence && item) list = true;
    empty = blank; at += line.length + 1;
  }
  found.push(source.slice(start));
  return found.filter((part, index) => part.trim() || index === found.length - 1);
}

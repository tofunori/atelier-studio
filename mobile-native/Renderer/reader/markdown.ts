import {fromMarkdown} from 'mdast-util-from-markdown';
import {gfmFromMarkdown} from 'mdast-util-gfm';
import {mathFromMarkdown} from 'mdast-util-math';
import {gfm} from 'micromark-extension-gfm';
import {math} from 'micromark-extension-math';
import {highlighted} from './code.ts';
import {formula} from './math.ts';
import {align, element, setOrigin, together} from './origin.ts';
import {notes, type Heading, type Host, type Page} from './latex.ts';

/** Reads Markdown. `base` is where the text starts in its document. */
export function markdown(source: string, host: Host, prefix = ''): Page {
  const root = element('div', 'doc'), outline: Heading[] = [];
  // A YAML header is for the tools, not for the eye.
  const head = /^---\n[\s\S]*?\n---\n/.exec(source)?.[0].length ?? 0;
  const text = source.slice(head);
  const tree = fromMarkdown(text, {extensions: [gfm(), math()], mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()]});
  const defined = new Map<string, any>();
  (function collect(node: any) { if (node.type === 'definition' || node.type === 'footnoteDefinition') defined.set(node.type + node.identifier, node); for (const child of node.children || []) collect(child); })(tree);
  let serial = 0, calls = 0;
  const place = <T extends Node>(node: T, from: any, exact = false) => setOrigin(node, head + from.position.start.offset, head + from.position.end.offset, exact);

  const words = (node: any, target: Node) => {
    const start = node.position.start.offset, raw = text.slice(start, node.position.end.offset), value: string = node.value;
    let i = 0, j = 0, from = 0;
    const cut = (to: number) => { if (to > from) target.appendChild(setOrigin(document.createTextNode(together(value.slice(from, to))), head + start + (i - (to - from)), head + start + i, true)); from = to; };
    while (j < value.length) {
      if (raw[i] === value[j]) { i++; j++; continue; }
      cut(j);
      if (raw[i] === '\\') { i++; continue; }
      if (value[j - 1] === '\n' && /[ \t>]/.test(raw[i] || '')) { i++; continue; }
      const entity = /^&[#\w]+;/.exec(raw.slice(i));
      if (!entity) { target.appendChild(setOrigin(document.createTextNode(value.slice(j)), head + start, head + node.position.end.offset)); return; }
      target.appendChild(setOrigin(document.createTextNode(value[j]), head + start + i, head + start + i + entity[0].length));
      i += entity[0].length; j++; from = j;
    }
    cut(j);
  };
  const inside = (node: any, target: Node) => { for (const child of node.children || []) visit(child, target); return target; };
  function visit(node: any, target: Node) {
    const add = (made: HTMLElement) => { target.appendChild(made); return inside(node, made); };
    switch (node.type) {
      case 'text': words(node, target); break;
      case 'paragraph': add(element('p')); break;
      case 'heading': {
        const made = element(`h${Math.min(5, node.depth)}` as 'h1'); made.id = `${prefix}h${++serial}`; add(made);
        outline.push({id: made.id, title: made.textContent!.trim(), level: node.depth}); break;
      }
      case 'emphasis': add(element('em')); break;
      case 'strong': add(element('strong')); break;
      case 'delete': add(element('s')); break;
      case 'blockquote': add(element('blockquote')); break;
      case 'list': { const made = element(node.ordered ? 'ol' : 'ul'); if (node.ordered && node.start > 1) (made as HTMLOListElement).start = node.start; add(made); break; }
      case 'listItem': { const made = element('li'); if (node.checked != null) made.className = node.checked ? 'done' : 'todo'; add(made); break; }
      case 'thematicBreak': target.appendChild(element('hr')); break;
      case 'break': target.appendChild(element('br')); break;
      case 'inlineCode': { const made = element('code'); const start = head + node.position.start.offset + 1; made.append(setOrigin(document.createTextNode(node.value), start, start + node.value.length, true)); target.appendChild(made); break; }
      case 'code': target.appendChild(place(highlighted(node.value, node.lang || ''), node)); break;
      case 'math': target.appendChild(place(formula(node.value, true), node)); break;
      case 'inlineMath': target.appendChild(place(formula(node.value, text.startsWith('$$', node.position.start.offset), {}, 'span'), node)); break;
      case 'link': case 'linkReference': {
        const url = node.url ?? defined.get('definition' + node.identifier)?.url ?? '';
        const made = element('a'); made.href = url; add(made); break;
      }
      case 'image': case 'imageReference': {
        const made = element('div', 'media'); host.picture(made, node.url ?? defined.get('definition' + node.identifier)?.url ?? '');
        if (node.alt) made.dataset.alt = node.alt;
        target.appendChild(place(made, node)); break;
      }
      case 'footnoteReference': {
        const call = element('sup', 'note', String(++calls)), body = element('span');
        const definition = defined.get('footnoteDefinition' + node.identifier); if (definition) inside(definition, body);
        notes.set(call, body); target.appendChild(place(call, node)); break;
      }
      case 'table': {
        const holder = element('div', 'grid'), table = element('table'); holder.append(table);
        node.children.forEach((line: any, index: number) => {
          const row = element('tr'); line.children.forEach((cell: any, column: number) => {
            const made = element(index ? 'td' : 'th'); if (node.align?.[column] === 'right') made.className = 'num'; inside(cell, made); row.append(made);
          }); table.append(row);
        });
        align(table); target.appendChild(holder); break;
      }
      case 'html': { const shown = node.value.replace(/<!--[\s\S]*?-->/g, '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ''); if (shown.trim()) target.appendChild(document.createTextNode(shown)); break; }
      case 'definition': case 'footnoteDefinition': break;
      default: inside(node, target);
    }
  }
  inside(tree, root);
  return {root, outline, title: outline[0]?.title};
}

import hljs from 'highlight.js/lib/common';
import latexGrammar from 'highlight.js/lib/languages/latex';
import {element} from './origin.ts';
hljs.registerLanguage('latex', latexGrammar);

const NAMES: Record<string, string> = {tex: 'latex', py: 'python', sh: 'bash', yml: 'yaml', ipython3: 'python', js: 'javascript', ts: 'typescript', md: 'markdown', jl: 'julia'};
export function highlighted(text: string, language: string): HTMLElement {
  const pre = element('pre'), code = element('code'), name = NAMES[language] || language;
  if (name && hljs.getLanguage(name) && text.length < 200_000) code.innerHTML = hljs.highlight(text, {language: name}).value;
  else code.textContent = text;
  pre.append(code);
  return pre;
}

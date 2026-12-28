import katex from 'katex';
import {element} from './origin.ts';

/** An equation, or its source when KaTeX cannot draw it. Only the drawing is
 * put in the page: a second copy in MathML would come along with every quote. */
export function formula(body: string, display: boolean, macros: Record<string, string> = {}, name: 'span' | 'div' = display ? 'div' : 'span'): HTMLElement {
  const made = element(name, display ? 'eq' : 'math');
  made.setAttribute('role', 'math'); made.setAttribute('aria-label', body.trim());
  try { katex.render(body, made, {displayMode: display, throwOnError: true, trust: false, strict: false, output: 'html', maxExpand: 500, macros: {...macros}}); }
  catch { made.className += ' raw'; made.textContent = body.trim(); }
  return made;
}

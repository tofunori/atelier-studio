import {codeWordNodes, plainCodeWords} from '../../core/code_words';
import {issueOpens, issuePlace, type LatexCompileLog, type LatexIssue, type CompileChipKind} from './compile';

const escapeHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** Le journal en HTML. Ne mènent quelque part que les lignes d'un problème de
 *  la liste : les autres « l.12 » du journal, qui garde toutes les passes, ne
 *  disent pas de quel fichier elles parlent. */
export function journalHtml({log, issues}: LatexCompileLog): string {
  const places = new Map<string, number>();
  // Le journal nomme la ligne où TeX s'est arrêté ; la faute est parfois avant.
  const logged = (issue: LatexIssue) => issue.log ?? issue;
  issues.forEach((issue, index) => {
    const {message, severity} = issue, {file, line} = logged(issue);
    if (issueOpens(issue)) places.set(severity === 'error' ? `${file}:${line}` : `${message}|${line}`, index);
  });
  let error: number | undefined;
  return log.split('\n').map((line) => {
    let kind = '', label = '', target: number | undefined;
    const located = /^(?:error: )?(.+?:\d+): /.exec(line)?.[1];
    if (located && places.has(located)) {
      kind = 'tl-err'; label = located; target = error = places.get(located);
    } else if (/^(?:!|error: )|Fatal error|Emergency stop/.test(line)) {
      kind = 'tl-err';
    } else if (/^l\.\d/.test(line)) {
      label = /^l\.\d+/.exec(line)?.[0] || '';
      if (error !== undefined && logged(issues[error]!).line === Number(label.slice(2))) target = error;
    } else if (/^LaTeX Warning|^(?:Package|Class) .* Warning|Overfull|Underfull/.test(line)) {
      kind = 'tl-warn';
      const at = /(?:on input line|at lines?) (\d+)/.exec(line);
      const message = line.slice(0, at?.index).replace(/^\S.*? Warning: /, '').trim();
      label = at?.[0] || ''; target = places.get(`${message}|${at?.[1]}`);
    }
    let html = escapeHtml(line);
    if (target !== undefined) {
      const from = line.indexOf(label), to = from + label.length;
      html = `${escapeHtml(line.slice(0, from))}<span class="tl-jump" data-issue="${target}">${escapeHtml(label)}</span>${escapeHtml(line.slice(to))}`;
    }
    return kind ? `<span class="${kind}">${html}</span>` : html;
  }).join('\n');
}

/** The console consumes the real coordinator state; it never starts its own build. */
export function createLatexConsolePanel(doc: Document, win: Window, compile: () => void, reveal: (issue: LatexIssue) => void) {
  const panel = doc.getElementById('texlog') as HTMLElement;
  const build = doc.getElementById('build') as HTMLButtonElement;
  const status = doc.getElementById('tlStatus') as HTMLElement;
  const issues = doc.getElementById('tlIssues') as HTMLElement;
  const journal = doc.getElementById('tlBody') as HTMLElement;
  const problemsTab = doc.getElementById('tlProblemsTab') as HTMLButtonElement;
  const logTab = doc.getElementById('tlLogTab') as HTMLButtonElement;
  const copy = doc.getElementById('tlCopy') as HTMLButtonElement;
  const retry = doc.getElementById('tlRetry') as HTMLButtonElement;
  const chat = doc.getElementById('tlChat') as HTMLButtonElement;
  const resize = doc.getElementById('tlResize') as HTMLElement;
  let last: LatexCompileLog | null = null, running = false;
  // Le journal d'une thèse compte des milliers de lignes : dessiné à l'ouverture de son onglet.
  let journalStale = false;
  const originalIcon = build.querySelector('svg')!.outerHTML;
  const glyph = (path: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  // The icon only changes while running; the outcome is a CSS dot on #build[data-compile].
  const runIcon = glyph('<path d="M12 3a9 9 0 1 1-9 9"/>');
  function tab(log: boolean) {
    journal.hidden = !log; issues.hidden = log;
    if (log && last && journalStale) { journal.innerHTML = journalHtml(last); journalStale = false; }
    problemsTab.setAttribute('aria-pressed', String(!log)); logTab.setAttribute('aria-pressed', String(log));
  }
  const open = (force?: boolean) => panel.classList.toggle('open', force ?? !panel.classList.contains('open'));
  const availableHeight = () => Math.max(120, Math.min(380, Math.floor(win.innerHeight * .6)));
  function height(value: number) {
    const next = Math.max(120, Math.min(availableHeight(), value));
    panel.style.height = `${next}px`; resize.setAttribute('aria-valuenow', String(next));
    resize.setAttribute('aria-valuemax', String(availableHeight()));
  }
  height(180);
  resize.onpointerdown = event => {
    event.preventDefault(); const y = event.clientY, initial = panel.getBoundingClientRect().height;
    resize.setPointerCapture(event.pointerId);
    resize.onpointermove = e => height(initial + y - e.clientY);
    resize.onpointerup = resize.onpointercancel = () => { resize.onpointermove = null; };
  };
  resize.onkeydown = event => {
    if (!['ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
    event.preventDefault(); const current = Number(resize.getAttribute('aria-valuenow'));
    height(event.key === 'Home' ? 120 : event.key === 'End' ? availableHeight() : current + (event.key === 'ArrowUp' ? 20 : -20));
  };
  const onResize = () => height(Number(resize.getAttribute('aria-valuenow')));
  win.addEventListener('resize', onResize);
  problemsTab.onclick = () => tab(false); logTab.onclick = () => tab(true);
  retry.onclick = () => { if (!running) compile(); };
  copy.onclick = async () => {
    try { await win.navigator.clipboard.writeText(last?.log || ''); copy.title = 'Journal copié'; }
    catch { tab(true); copy.title = 'Sélectionnez le journal pour le copier'; }
  };
  journal.addEventListener('click', (event) => {
    const index = (event.target as Element | null)?.closest<HTMLElement>('.tl-jump')?.dataset.issue;
    const issue = last?.issues[Number(index)];
    if (issue) reveal(issue);
  });
  tab(false); copy.disabled = chat.disabled = true;
  const part = (name: string, ...content: (Node | string)[]): HTMLElement => {
    const element = doc.createElement('span'); element.className = name; element.append(...content);
    return element;
  };
  /** Une rangée : la faute, quoi faire, où. Toute la rangée y mène ; un fichier
   *  de la distribution TeX est nommé, sans lien trompeur. */
  function row(issue: LatexIssue, _index: number, all: readonly LatexIssue[]): HTMLElement {
    const {severity, message, text, hint, name, line} = issue;
    const element = doc.createElement(issueOpens(issue) ? 'button' : 'div');
    element.className = `tl-issue ${severity}`;
    const told = part('tl-told', part('tl-text', ...codeWordNodes(doc, text ?? [message])));
    if (hint?.length) told.append(part('tl-hint', ...codeWordNodes(doc, hint)));
    element.append(told);
    // Ce que TeX a dit, quand la rangée le dit autrement.
    if (text && plainCodeWords(text) !== message) element.title = message;
    const place = issuePlace(issue, all);
    if (place) {
      const where = part('tl-where', place); element.append(where);
      if (name) where.title = `${name}, ligne ${line}`;
    }
    if (issueOpens(issue)) element.onclick = () => reveal(issue);
    return element;
  }
  function render(log: LatexCompileLog) {
    last = log; journalStale = true;
    copy.disabled = chat.disabled = !log.log;
    issues.replaceChildren(...log.issues.map(row));
    if (!log.issues.length) { const empty = doc.createElement('span'); empty.className = 'tl-empty'; empty.textContent = 'Aucun problème.'; issues.append(empty); }
    (doc.getElementById('tlIssueCount') as HTMLElement).textContent = String(log.issues.length);
    if (!log.ok) open(true);
    tab(log.ok && !journal.hidden);
  }
  return {
    open, render,
    state(kind: CompileChipKind, message: string) {
      running = kind === 'run'; build.dataset.compile = kind;
      build.querySelector('svg')!.outerHTML = kind === 'run' ? runIcon : originalIcon;
      build.setAttribute('aria-busy', String(running)); build.disabled = retry.disabled = running;
      build.title = running ? message : kind === 'err' ? 'Échec — ouvrir la console via ⋯' : 'Compiler (⌘B)';
      status.textContent = running ? message : kind === 'err' ? 'Échec' : 'Réussie'; status.title = message;
      status.dataset.state = kind;
      if (kind === 'err') { open(true); }
    },
    dispose() { win.removeEventListener('resize', onResize); },
  };
}

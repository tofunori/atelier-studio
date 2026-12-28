// « La marge » dans un message envoyé : le nom du document une fois, le repère
// dans la marge, le passage puis la note.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { renderUi } from '../../test/render';
import { UserTurn } from './turns';
import { receiveFileCards, resetFileCards } from '../../lib/chatFileCards';
import { setLanguage, t } from '../../lib/i18n';
import type { AgentEvent } from '../../lib/ws';

beforeEach(() => setLanguage('fr'));
afterEach(() => { cleanup(); vi.restoreAllMocks(); resetFileCards(); });

const text = '/Documents/Mon projet/methods_en.tex (L122-123) : « providing a lower bound on the organic\ncontribution). »\nCommentaire : ca veut dire quoi ca';
const word = (place: string, quote: string, note = '(voir passage)') =>
  `/Documents/Thèse/Chapitre1 revCK.docx (${place}) : « ${quote} »\nCommentaire : ${note}`;

function renderTurn(value: string, more: Partial<Extract<AgentEvent, { kind: 'user' }>> = {}, editingText: string | null = null) {
  const onEditingChange = vi.fn();
  const onEditSend = vi.fn();
  renderUi(<UserTurn event={{ kind: 'user', text: value, ...more }} index={0} timeFormat="24h" pinned={false}
    renderBubbleText={(shown) => shown} editingText={editingText} onEditingChange={onEditingChange}
    onEditSend={onEditSend} restoresFiles={() => true} onRevert={vi.fn()} onTogglePin={vi.fn()} onOpenPaste={vi.fn()} />);
  return { onEditingChange, onEditSend };
}
const read = (selector: string) => [...document.querySelectorAll(selector)].map((el) => el.textContent);
const names = () => read('.margin-document .margin-name');
const marks = () => read('.margin-note > .margin-mark');
function opened(click: () => void) {
  const seen = vi.fn();
  window.addEventListener('chat-open-file', seen, { once: true });
  click();
  return (seen.mock.calls[0][0] as CustomEvent).detail;
}

it('montre un passage une fois, ouvre son document à la bonne ligne, et modifie la note', () => {
  const { onEditingChange } = renderTurn(text, { label: 'methods_en.tex (lines 122-123)' });
  expect(names()).toEqual(['methods_en.tex']);
  expect(marks()).toEqual(['L122–123']);
  const bubble = document.querySelector('.user-bubble')!;
  expect(bubble).not.toHaveTextContent('/Documents');
  expect(bubble).not.toHaveTextContent('Commentaire :');
  // Ni pictogramme ni vignette.
  expect(bubble.querySelector('svg, img')).toBeNull();
  expect(screen.getByText('ca veut dire quoi ca')).toBeTruthy();
  const path = '/Documents/Mon projet/methods_en.tex';
  expect(opened(() => fireEvent.click(document.querySelector('button.margin-name')!))).toMatchObject({ rel: path, line: null });
  expect(opened(() => fireEvent.click(document.querySelector('button.margin-mark')!))).toMatchObject({ rel: path, line: '122-123' });
  fireEvent.click(screen.getByRole('button', { name: t('action.edit-resend') }));
  expect(onEditingChange).toHaveBeenCalledWith('ca veut dire quoi ca');
});

it('pendant la modification, la note n’est que dans le champ et son passage reste au-dessus', () => {
  const { onEditSend } = renderTurn(text, {}, 'que veut dire « lower bound » ?');
  expect(screen.queryByText('ca veut dire quoi ca')).toBeNull();
  expect(document.querySelector('.margin-passage')).toHaveTextContent('providing a lower bound');
  fireEvent.click(screen.getByRole('button', { name: t('action.send') }));
  expect(onEditSend).toHaveBeenCalledWith(0, text, text.replace('ca veut dire quoi ca', 'que veut dire « lower bound » ?'));
});

it('range par document : les passages d’abord, puis le fichier joint sans note', () => {
  renderTurn(`Vérifie ces passages\n\n${text}\n\npaper.pdf (p.7) : « Autre passage »\nCommentaire : Pourquoi ?`,
    { label: 'methods_en.tex (lines 122-123) · paper.pdf (lines 7) · data.csv' });
  expect(names()).toEqual(['methods_en.tex', 'paper.pdf', 'data.csv']);
  expect(marks()).toEqual(['L122–123', 'p. 7']);
  const bubble = document.querySelector('.user-bubble')!;
  expect(bubble.textContent!.startsWith('Vérifie ces passages')).toBe(true);
  expect(opened(() => fireEvent.click(document.querySelectorAll('button.margin-mark')[1]))).toMatchObject({ rel: 'paper.pdf', line: null, page: 7 });
});

it('un passage coupé se déplie ; une ligne qui tient reste du texte', () => {
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.textContent!.length > 80 ? 900 : 100;
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
  renderTurn(`notes.md (p.L1-8) : « ${'Texte long. '.repeat(45)} »\nCommentaire : À préciser\n\nnotes.md (p.L9) : « Court. »\nCommentaire : Bien`);
  expect(document.querySelectorAll('.margin-passage')).toHaveLength(2);
  expect(document.querySelectorAll('.margin-unfold')).toHaveLength(1);
  expect(screen.getByText('À préciser')).toBeTruthy();
  const unfold = document.querySelector('.margin-unfold')!;
  expect(unfold).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(unfold);
  expect(document.querySelector('.margin-unfold')).toHaveAttribute('aria-expanded', 'true');
  expect(document.querySelector('.margin-passage.is-open')).toBeTruthy();
  fireEvent.click(document.querySelector('.margin-unfold')!);
  expect(document.querySelector('.margin-passage.is-open')).toBeNull();
});

it('un passage sans repère laisse sa marge vide', () => {
  renderTurn(`${text}\n\nnotes.md : « Sélection Markdown »\nCommentaire : Seconde question`,
    { label: 'methods_en.tex (lines 122-123) · notes.md : « Sélection Markdown »' });
  expect(names()).toEqual(['methods_en.tex', 'notes.md']);
  expect(marks()).toEqual(['L122–123', '']);
  expect(screen.getByText('Seconde question')).toBeTruthy();
});

it('plusieurs notes du même Word : le nom une fois, un ¶ par note, rien sous un passage sans note', () => {
  renderTurn(`Revoir ces deux points.\n\n${word('p12', '0.0021/summer', 'Par été ou par an ?')}\n\n${word('p14-p15', 'seven summers')}`,
    { label: 'Chapitre1 revCK.docx' });
  expect(names()).toEqual(['Chapitre1 revCK.docx']);
  expect(marks()).toEqual(['¶ 12', '¶ 14–15']);
  expect(read('.margin-comment')).toEqual(['Par été ou par an ?']);
  // Atelier ne sait pas ouvrir un Word à un paragraphe : le ¶ se lit, sans clic.
  expect(document.querySelector('button.margin-mark')).toBeNull();
});

it('dit de qui vient la bulle Word citée', () => {
  renderTurn(`${word('p12, bulle de Christophe', "le schéma est celui de l'exemple", "Compare avec l'énoncé")}\n\n${word('p13, brouillon de réponse à Christophe', 'à nuancer')}`);
  expect(read('.margin-source')).toEqual(['Bulle de Christophe', 'Réponse à Christophe, pas encore envoyée']);
});

it('une note posée sur la page, sans passage, n’a pas de ligne vide au-dessus', () => {
  renderTurn('TP2.pdf (p. 3) : «  »\nCommentaire : Attention aux unités', { label: 'TP2.pdf (lines 3)' });
  expect(marks()).toEqual(['p. 3']);
  expect(read('.margin-comment')).toEqual(['Attention aux unités']);
  expect(document.querySelector('.margin-passage')).toBeNull();
});

it('deux cellules d’un cahier gardent chacune leur nom, qui ouvre le cahier', () => {
  renderTurn('a/albedo.ipynb [5] (L2-3) : « x = 1 »\nCommentaire : Pourquoi ?\n\na/albedo.ipynb Out[7] (L1) : « 0.42 »\nCommentaire : (voir passage)',
    { label: 'albedo.ipynb [5] (lines 2-3) · albedo.ipynb Out[7] (lines 1)' });
  expect(names()).toEqual(['albedo.ipynb [5]', 'albedo.ipynb Out[7]']);
  expect(marks()).toEqual(['L2–3', 'L1']);
  expect(document.querySelector('button.margin-mark')).toBeNull();
  expect(opened(() => fireEvent.click(document.querySelector('button.margin-name')!))).toMatchObject({ rel: 'a/albedo.ipynb', line: null });
});

it('au-delà de quatre notes, trois se montrent et le reste attend', () => {
  const notes = (n: number) => Array.from({ length: n }, (_, i) => word(`p${i + 1}`, `passage ${i + 1}`, `note ${i + 1}`)).join('\n\n');
  renderTurn(notes(4));
  expect(marks()).toHaveLength(4);
  expect(document.querySelector('.margin-more')).toBeNull();
  cleanup();
  renderTurn(notes(7));
  expect(marks()).toEqual(['¶ 1', '¶ 2', '¶ 3']);
  fireEvent.click(screen.getByRole('button', { name: '4 autres notes' }));
  expect(marks()).toHaveLength(7);
  fireEvent.click(screen.getByRole('button', { name: 'Replier' }));
  expect(marks()).toHaveLength(3);
});

it('des fichiers sans note : leurs noms, puis la phrase dans la même colonne', () => {
  receiveFileCards([
    { path: '/u/s41561.pdf', size: 3_100_000, pages: 14, title: 'Wildfire smoke darkens glacier ice', journal: 'Nature Geoscience', year: '2026' },
    { path: '/u/obs.csv', size: 24_000 },
    { path: '/u/parti.csv', missing: true },
  ]);
  renderTurn('Compare-les.', { files: ['s41561.pdf', 'obs.csv', 'parti.csv'].map((name) => ({ name, path: `/u/${name}`, kind: 'file' as const })) });
  expect(names()).toEqual(['Wildfire smoke darkens glacier ice', 'obs.csv', `parti.csv${t('chat.file-missing')}`]);
  expect(document.querySelector('.user-bubble .margin-words')).toHaveTextContent('Compare-les.');
  // Le reste se lit au survol.
  const [article, table] = [...document.querySelectorAll('button.margin-name')];
  expect(article.getAttribute('title')).toBe(`Wildfire smoke darkens glacier ice\nNature Geoscience · 2026 · ${t('chat.file-pages', { n: 14 })} · 3,1 Mo\n/u/s41561.pdf`);
  expect(table.getAttribute('title')).toMatch(/^24 Ko\n\/u\/obs\.csv$/);
  // Introuvable : rien à ouvrir.
  expect(document.querySelectorAll('button.margin-name')).toHaveLength(2);
  expect(opened(() => fireEvent.click(article))).toMatchObject({ rel: '/u/s41561.pdf', line: null });
});

it('un fichier joint et regardé n’est nommé qu’une fois, sa place dans la marge', () => {
  renderTurn('Est-ce clair ?', {
    files: [{ name: 'revCK.docx', path: '/p/revCK.docx', kind: 'file' }],
    liveContext: { path: '/p/revCK.docx', name: 'revCK.docx', paragraph: 308 },
  });
  expect(names()).toEqual(['revCK.docx']);
  expect(document.querySelector('.margin-document .margin-mark')).toHaveTextContent('¶ 308');
  expect(document.querySelector('.user-live-context')).toBeNull();
});

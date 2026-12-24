import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderUi } from '../../test/render';
import { annotationCards } from '../../lib/annotationCards';
import { UserTurn } from './turns';
import { t } from '../../lib/i18n';

afterEach(cleanup);
const text = '/Documents/Mon projet/methods_en.tex (L122-123) : « providing a lower bound on the organic\ncontribution). »\nCommentaire : ca veut dire quoi ca';
function renderTurn(value = text, label = 'methods_en.tex (lines 122-123)', editingText: string | null = null) {
  const onEditingChange = vi.fn();
  const onEditSend = vi.fn();
  renderUi(<UserTurn event={{kind:'user',text:value,label}} index={0} timeFormat="24h" pinned={false}
    renderBubbleText={value=>value} editingText={editingText} onEditingChange={onEditingChange}
    onEditSend={onEditSend} restoresFiles={() => true} onRevert={vi.fn()} onTogglePin={vi.fn()} onOpenPaste={vi.fn()} />);
  return { onEditingChange, onEditSend };
}
it('renders one source, opens it, and edits the question asked on it', () => {
  const { onEditingChange } = renderTurn();
  expect(document.querySelectorAll('.chat-annotation-card')).toHaveLength(1);
  expect(document.querySelector('.user-file-attachment')).toBeNull();
  expect(document.querySelector('.user-bubble')?.textContent).not.toContain('/Documents');
  expect(document.querySelector('.user-bubble')?.textContent).not.toContain('Commentaire :');
  expect(screen.getByText('ca veut dire quoi ca')).toBeTruthy();
  const opened = vi.fn();
  window.addEventListener('chat-open-file', opened, {once:true});
  fireEvent.click(screen.getByRole('button',{name:/methods_en.tex/}));
  expect((opened.mock.calls[0][0] as CustomEvent).detail).toMatchObject({rel:'/Documents/Mon projet/methods_en.tex',line:'122-123'});
  fireEvent.click(screen.getByRole('button',{name:t('action.edit-resend')}));
  expect(onEditingChange).toHaveBeenCalledWith('ca veut dire quoi ca');
});
it('edits the question in the field, once, and keeps its source and passage', () => {
  const { onEditSend } = renderTurn(text, undefined, 'que veut dire « lower bound » ?');
  expect(screen.queryByText('ca veut dire quoi ca')).toBeNull();
  expect(document.querySelector('.chat-annotation-quote')?.textContent).toContain('providing a lower bound');
  fireEvent.click(screen.getByRole('button',{name:t('action.send')}));
  expect(onEditSend).toHaveBeenCalledWith(0, text, text.replace('ca veut dire quoi ca', 'que veut dire « lower bound » ?'));
});
it('keeps the prompt, multiple annotations and unrelated attachments, and opens the PDF page', async () => {
  renderTurn(`Vérifie ces passages\n\n${text}\n\npaper.pdf (p.7) : « Autre passage »\nCommentaire : Pourquoi ?`, 'methods_en.tex (lines 122-123) · paper.pdf (lines 7) · data.csv');
  expect(document.querySelectorAll('.chat-annotation-card')).toHaveLength(2);
  await waitFor(() => expect(document.querySelectorAll('.user-file-attachment')).toHaveLength(1));
  expect(document.querySelector('.user-file-attachment .file-card-title')?.textContent).toBe('data.csv');
  expect(screen.getByText('Vérifie ces passages')).toBeTruthy();
  const opened = vi.fn();
  window.addEventListener('chat-open-file', opened, {once:true});
  fireEvent.click(screen.getByRole('button',{name:/paper.pdf/}));
  expect((opened.mock.calls[0][0] as CustomEvent).detail).toMatchObject({rel:'paper.pdf',line:null,page:7});
});
it('expands long excerpts without hiding the comment', () => {
  renderTurn(`notes.md (p.L1-8) : « ${'Texte long. '.repeat(45)} »\nCommentaire : À préciser`, 'notes.md (lines 1-8)');
  expect(document.querySelector('.chat-annotation-quote.is-collapsed')).toBeTruthy();
  expect(screen.getByText('À préciser')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:t('passage.expand')}));
  expect(document.querySelector('.chat-annotation-quote.is-collapsed')).toBeNull();
});
it('leaves ordinary and malformed messages intact', () => {
  for (const value of ['Explique ceci', 'notes.md (p.1) : « Citation sans enveloppe complète »']) {
    expect(annotationCards(value)).toEqual({prompt:value,cards:[]});
  }
});
it('handles Markdown without a recovered source line alongside LaTeX', () => {
  renderTurn(`${text}\n\nnotes.md : « Sélection Markdown »\nCommentaire : Seconde question`, 'methods_en.tex (lines 122-123) · notes.md : « Sélection Markdown »');
  expect(document.querySelectorAll('.chat-annotation-card')).toHaveLength(2);
  expect(screen.getByText('ca veut dire quoi ca')).toBeTruthy();
  expect(screen.getByText('Seconde question')).toBeTruthy();
  expect(document.querySelectorAll('.chat-annotation-location')).toHaveLength(1);
  expect(document.querySelector('.user-file-attachment')).toBeNull();
});

it('decodes Word annotations by paragraph and renders them like the others', () => {
  const docx = 'Revoir ces deux points.\n\n/Documents/Thèse/Chapitre1 revCK.docx (p12) : « 0.0021/summer »\nCommentaire : Par été ou par an ?\n\n/Documents/Thèse/Chapitre1 revCK.docx (p14-p15) : « seven summers »\nCommentaire : (voir passage)';
  const parsed = annotationCards(docx);
  expect(parsed.prompt).toBe('Revoir ces deux points.');
  expect(parsed.cards.map(card => [card.name, card.location, card.quote, card.comment, card.line, card.page])).toEqual([
    ['Chapitre1 revCK.docx', '¶ 12', '0.0021/summer', 'Par été ou par an ?', null, null],
    ['Chapitre1 revCK.docx', '¶ 14–15', 'seven summers', '', null, null],
  ]);
  renderTurn(docx, 'Chapitre1 revCK.docx');
  expect(document.querySelectorAll('.chat-annotation-card')).toHaveLength(2);
  expect(screen.getByText('· ¶ 12')).toBeTruthy();
});

it('decodes a passage taken from a Word comment bubble and names its author', () => {
  const docx = '/Documents/GEO1063/TP6.docx (p12, bulle de Thierry) : « le schéma est celui de l\'exemple »\nCommentaire : Compare avec l\'énoncé\n\n/Documents/GEO1063/TP6.docx (bulle de Christophe) : « 0,6 »\nCommentaire : (voir passage)';
  const parsed = annotationCards(docx);
  expect(parsed.cards.map(card => [card.location, card.bubble, card.quote, card.comment])).toEqual([
    ['¶ 12', 'Thierry', 'le schéma est celui de l\'exemple', 'Compare avec l\'énoncé'],
    ['', 'Christophe', '0,6', ''],
  ]);
  // « bulle de » n'est lu que pour un .docx.
  expect(annotationCards('notes.md (bulle de X) : « a »\nCommentaire : b').cards[0].bubble).toBeUndefined();
  renderTurn(docx, 'TP6.docx');
  expect(screen.getByText(`· ${t('chat.bubble-of', { name: 'Thierry' })}`)).toBeTruthy();
});

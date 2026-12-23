import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { setLanguage } from '../lib/i18n';
import { ReadingChatOverlay } from './ReadingChatOverlay';
import { createThreadEventStore } from '../lib/threadEventStore';
import { openUrl } from '@tauri-apps/plugin-opener';
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn(async () => undefined) }));
beforeAll(() => setLanguage('fr'));
afterEach(cleanup);
const setup = (extra = {}) => {
  const props = {threadId:'a',store:createThreadEventStore({a:[{kind:'text',text:'Réponse initiale'}]}),topLayer:false,prompt:'',onPromptChange:vi.fn(),count:2,disabled:false,working:false,onSend:vi.fn(),onClear:vi.fn(),...extra};
  return {props,...render(<ReadingChatOverlay {...props}/>)};
};
it('keeps response collapsed until requested and follows the active conversation', () => {
  const {props,rerender}=setup();
  expect(screen.queryByText('Réponse initiale')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Dernière réponse'}));
  expect(screen.getByText('Réponse initiale')).toBeTruthy();
  act(()=>props.store.update(prev=>({...prev,a:[{kind:'streaming',text:'Nouvelle réponse'}]})));
  expect(screen.getByRole('region',{name:'Dernière réponse'}).textContent).toBe('Nouvelle réponse');
  rerender(<ReadingChatOverlay {...props} threadId="b"/>);
  expect(screen.queryByRole('region',{name:'Dernière réponse'})).toBeNull();
});
it('renders a table and a link like the conversation does', () => {
  const text = '| Méthode | Source |\n| --- | --- |\n| Dilution | [Khan](https://example.org/khan) |';
  setup({store:createThreadEventStore({a:[{kind:'text',text}]})});
  fireEvent.click(screen.getByRole('button',{name:'Dernière réponse'}));
  expect(screen.getByRole('table').closest('.chat-md .md-table')).toBeTruthy();
  // un <a> nu remplaçait toute l'app par la page du lien
  expect(fireEvent.click(screen.getByRole('link',{name:'Khan'}))).toBe(false);
  expect(openUrl).toHaveBeenCalledWith('https://example.org/khan');
});
it('shows the answer while it is being written', () => {
  const {props}=setup();
  fireEvent.click(screen.getByRole('button',{name:'Dernière réponse'}));
  act(()=>props.store.update(prev=>({...prev,a:[...prev.a,{kind:'user',text:'Et ensuite ?'},{kind:'streaming',text:'La neige'}]})));
  // Only the text grows: the thread's displayed list is not published again.
  act(()=>props.store.update(prev=>({...prev,a:[...prev.a.slice(0,-1),{kind:'streaming',text:'La neige fond en juin.'}]})));
  // Words being written are split into spans: read the whole region.
  const answer = () => screen.getByRole('region',{name:'Dernière réponse'}).textContent;
  expect(answer()).toBe('La neige fond en juin.');
  act(()=>props.store.update(prev=>({...prev,a:[...prev.a.slice(0,-1),{kind:'text',text:'La neige fond en juillet.'}]})));
  expect(answer()).toBe('La neige fond en juillet.');
});
it('separates annotation-only sends, normal sends and removal from draft', () => {
  const {props}=setup();
  fireEvent.click(screen.getByRole('button',{name:'Envoyer les annotations'}));
  expect(props.onSend).toHaveBeenLastCalledWith(true);
  fireEvent.click(screen.getByRole('button',{name:'Envoyer au chat'}));
  expect(props.onSend).toHaveBeenLastCalledWith(false);
  fireEvent.click(screen.getByRole('button',{name:'Retirer les annotations du brouillon'}));
  expect(props.onClear).toHaveBeenCalledOnce();
});
it('has no empty annotation bar, blocks disconnected sends and permits multiline input', () => {
  const {props}=setup({count:0,disabled:true,prompt:'Question'});
  expect(screen.queryByRole('group',{name:'Annotations en attente'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Envoyer au chat'}));
  fireEvent.keyDown(screen.getByRole('textbox'),{key:'Enter'});
  fireEvent.keyDown(screen.getByRole('textbox'),{key:'Enter',shiftKey:true});
  expect(props.onSend).not.toHaveBeenCalled();
});

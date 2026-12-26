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
it('le volet replié ne suit plus le fil et retrouve toute la réponse à la réouverture', () => {
  const store = createThreadEventStore({a:[{kind:'streaming',text:'Le vent'}]});
  const read = vi.spyOn(store, 'getCommitted');
  const live = vi.spyOn(store, 'liveText');
  const subscribe = vi.spyOn(store, 'subscribe');
  const {props,rerender} = setup({store});
  const toggle = () => fireEvent.click(screen.getByRole('button',{name:'Dernière réponse'}));
  const answer = () => screen.getByRole('region',{name:'Dernière réponse'}).textContent;
  act(() => store.update({a:[{kind:'streaming',text:'Le vent se lève.'}]}));
  rerender(<ReadingChatOverlay {...props} prompt="Où ?"/>);
  expect(read).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
  expect(live).not.toHaveBeenCalled();
  toggle();
  expect(answer()).toBe('Le vent se lève.');
  read.mockClear();
  rerender(<ReadingChatOverlay {...props} prompt="Où donc ?"/>);
  expect(read).not.toHaveBeenCalled();
  toggle();
  read.mockClear();
  live.mockClear();
  act(() => store.update({a:[{kind:'streaming',text:'Le vent souffle.'}]}));
  act(() => store.update({a:[{kind:'text',text:'Le vent souffle au nord.'},{kind:'user',text:'Et demain ?'}]}));
  expect(read).not.toHaveBeenCalled();
  expect(live).not.toHaveBeenCalled();
  toggle();
  expect(answer()).toBe('Le vent souffle au nord.');
});
it('changer de conversation replie le volet avant de lire le fil suivant', () => {
  const store = createThreadEventStore({a:[{kind:'text',text:'Ici'}],b:[{kind:'text',text:'Ailleurs'}]});
  const read = vi.spyOn(store, 'getCommitted');
  const {props,rerender} = setup({store});
  fireEvent.click(screen.getByRole('button',{name:'Dernière réponse'}));
  expect(screen.getByText('Ici')).toBeTruthy();
  read.mockClear();
  rerender(<ReadingChatOverlay {...props} threadId="b"/>);
  expect(read).not.toHaveBeenCalled();
  expect(screen.queryByRole('region')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Dernière réponse'}));
  expect(screen.getByText('Ailleurs')).toBeTruthy();
});
it('la saisie par le brouillon du lecteur laisse la réponse en place et se désabonne à la fermeture', () => {
  const listeners = new Set<() => void>();
  let value = '';
  const promptSource = {
    subscribe(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn); },
    get: () => value,
    set(next: string) { value = next; listeners.forEach(fn => fn()); },
  };
  const store = createThreadEventStore({a:[{kind:'text',text:'La montagne'}]});
  const read = vi.spyOn(store, 'getCommitted');
  const {unmount} = setup({store, promptSource, count:0});
  fireEvent.click(screen.getByRole('button',{name:'Dernière réponse'}));
  const text = screen.getByText('La montagne');
  read.mockClear();
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'Quelle altitude ?'}});
  expect(value).toBe('Quelle altitude ?');
  expect(screen.getByText('La montagne')).toBe(text);
  expect(read).not.toHaveBeenCalled();
  act(() => promptSource.set(''));
  expect(screen.getByRole('button',{name:'Envoyer au chat'})).toBeDisabled();
  unmount();
  expect(listeners.size).toBe(0);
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
it('applique les mêmes règles à la touche Entrée et à la soumission du formulaire de lecture', () => {
  const {props,rerender} = setup({count:0,disabled:true,prompt:'Question'});
  const input = screen.getByRole('textbox');
  const submit = () => fireEvent.submit(input.closest('form')!);
  submit();
  rerender(<ReadingChatOverlay {...props} disabled={false} prompt="  "/>);
  submit();
  rerender(<ReadingChatOverlay {...props} disabled={false}/>);
  fireEvent.keyDown(input, {key:'Enter',isComposing:true});
  fireEvent.keyDown(input, {key:'Enter',shiftKey:true});
  expect(props.onSend).not.toHaveBeenCalled();
  submit();
  expect(props.onSend).toHaveBeenCalledExactlyOnceWith(false);
  rerender(<ReadingChatOverlay {...props} disabled={false} prompt="" files={['notes.pdf']}/>);
  fireEvent.keyDown(input, {key:'Enter'});
  expect(props.onSend).toHaveBeenCalledTimes(2);
});

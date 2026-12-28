// Annuler et refaire dans le lecteur PDF : par annotation et par champ, sans
// jamais défaire ce qu'un agent, l'iPhone ou une autre fenêtre a écrit.
import test from 'node:test';
import assert from 'node:assert/strict';
import type {AtelierPdfUndoApi} from '../../src/browser/pdf_undo.ts';

await import('../../assets/pdf_undo.js');
const {createHistory} = (globalThis as unknown as {AtelierPdfUndo: AtelierPdfUndoApi}).AtelierPdfUndo;

const hl = (id: string, more = {}) => ({id, page: 1, kind: 'hl', rects: [[0.1, 0.2, 0.3, 0.02]], text: 'Passage ' + id, note: '', color: 'jaune', ...more});
/** Un lecteur en petit : sa liste, son historique, et ce que les autres écrivent. */
function reader(...start: any[]) {
  const history = createHistory();
  const me = {
    list: start as any[],
    save: () => history.record(me.list),
    ids: () => me.list.map(a => a.id).join(' '),
    get: (id: string) => me.list.find(a => a.id === id),
    elsewhere(change: () => void) { change(); history.seen(me.list); },
    go(way: 'undo' | 'redo') { const done = history[way](me.list); if (done) me.list = done.list; return done; },
    history,
  };
  history.seen(me.list);
  return me;
}

test('creating, changing and deleting are undone one by one, then done again', () => {
  const me = reader(hl('a'), hl('b'), hl('c'));
  me.list.push(hl('n')); me.save();
  me.get('n').color = 'bleu'; me.save();
  me.get('n').note = 'Une idée'; me.save();
  me.list = me.list.filter(a => a.id !== 'b'); me.save();

  assert.deepEqual(me.go('undo').restored.map(a => a.id), ['b']);
  assert.equal(me.ids(), 'a b c n', 'elle revient à sa place');
  me.go('undo'); assert.equal(me.get('n').note, '');
  me.go('undo'); assert.equal(me.get('n').color, 'jaune');
  me.go('undo'); assert.equal(me.ids(), 'a b c');
  assert.equal(me.go('undo'), null);

  me.go('redo'); assert.equal(me.get('n').color, 'jaune');
  me.go('redo'); me.go('redo'); assert.deepEqual([me.get('n').color, me.get('n').note], ['bleu', 'Une idée']);
  me.go('redo'); assert.equal(me.ids(), 'a c n');
  assert.equal(me.go('redo'), null);
});

test('a save that changes nothing is not a step, and undoing never makes one', () => {
  const me = reader(hl('a'));
  assert.equal(me.save(), null);
  me.get('a').color = 'vert'; assert.equal(me.save().length, 1);
  me.go('undo');
  assert.equal(me.save(), null);
  assert.ok(me.go('redo'), 'refaire reste possible après l’enregistrement');
});

test('a new gesture forgets what could be redone', () => {
  const me = reader(hl('a'));
  me.get('a').color = 'vert'; me.save(); me.go('undo');
  me.get('a').note = 'Autre'; me.save();
  assert.equal(me.go('redo'), null);
});

test('a comment still being written is no step: its first note creates it whole', () => {
  const me = reader();
  const fresh: any = hl('n', {fresh: true});
  me.list.push(fresh); assert.equal(me.save(), null);
  me.list = []; assert.equal(me.save(), null, 'abandonnée, elle n’a jamais existé');
  me.list = [fresh]; fresh.note = 'Première note'; delete fresh.fresh;
  assert.equal(me.save().length, 1);
  me.go('undo'); assert.equal(me.ids(), '');
  me.go('redo'); assert.equal(me.get('n').note, 'Première note');
  assert.equal('fresh' in me.get('n'), false);
});

test('what others wrote meanwhile stays: other annotations, other fields', () => {
  const me = reader(hl('a'), hl('b'));
  me.get('a').color = 'vert'; me.save();
  me.elsewhere(() => { me.get('a').note = 'De l’agent'; me.get('b').color = 'rose'; me.list.push(hl('agent')); });
  me.go('undo');
  assert.deepEqual([me.get('a').color, me.get('a').note, me.get('b').color], ['jaune', 'De l’agent', 'rose']);
  assert.equal(me.ids(), 'a b agent');
});

test('a field changed again elsewhere is left alone, and the step before is undone', () => {
  const me = reader(hl('a'));
  me.get('a').note = 'Ma note'; me.save();
  me.get('a').color = 'vert'; me.save();
  me.elsewhere(() => { me.get('a').color = 'rose'; });
  me.go('undo');
  assert.deepEqual([me.get('a').color, me.get('a').note], ['rose', '']);
  me.go('redo'); assert.equal(me.get('a').note, 'Ma note');
  assert.equal(me.go('redo'), null, 'l’étape sans effet est oubliée');
});

test('an annotation deleted elsewhere is never brought back', () => {
  const me = reader(hl('a'));
  me.get('a').color = 'vert'; me.save();
  me.list.push(hl('n')); me.save();
  me.get('n').note = 'Note'; me.save();
  me.elsewhere(() => { me.list = me.list.filter(a => a.id !== 'n'); });
  me.go('undo');
  assert.equal(me.ids(), 'a');
  assert.equal(me.get('a').color, 'jaune', 'on passe à l’étape d’avant');
  me.go('redo'); assert.equal(me.go('redo'), null); assert.equal(me.ids(), 'a');
});

test('undoing a creation spares an annotation someone else has written in', () => {
  const me = reader(hl('a'));
  me.list.push(hl('n')); me.save();
  me.elsewhere(() => { me.get('n').thread = [{by: 'claude', text: 'Réponse'}]; });
  assert.equal(me.go('undo'), null);
  assert.equal(me.ids(), 'a n');
});

test('the last digit of a number read back from the file is not a change', () => {
  const me = reader();
  me.list.push(hl('n', {rects: [[0.12345678901234567, 0.2, 0.3, 0.02]]})); me.save();
  me.elsewhere(() => { me.get('n').rects = [[0.12345678901234569, 0.2, 0.3, 0.02]]; });
  me.go('undo'); assert.equal(me.ids(), '');
});

test('a field added is taken away, a field removed comes back', () => {
  const me = reader(hl('a', {by: 'claude'}));
  me.get('a').codes = ['c1']; delete me.get('a').by; me.save();
  me.go('undo');
  assert.equal('codes' in me.get('a'), false); assert.equal(me.get('a').by, 'claude');
});

test('several annotations deleted together come back together; undoing keeps the objects in use', () => {
  const me = reader(hl('a'), hl('b'), hl('c')), c = me.get('c');
  me.list = [c]; assert.equal(me.save().length, 2);
  c.color = 'vert'; me.save();
  me.go('undo'); assert.equal(me.get('c'), c); assert.equal(c.color, 'jaune');
  me.go('undo'); assert.equal(me.ids(), 'a b c');
});

test('a deletion refused by the store leaves nothing to undo', () => {
  const me = reader(hl('a'), hl('b'));
  me.get('a').color = 'vert'; me.save();
  const b = me.get('b');
  me.list = [me.get('a')]; me.save();
  me.list.push(b); me.history.seen(me.list);      // l'enregistrement a échoué : elle est remise
  me.go('undo');
  assert.deepEqual([me.ids(), me.get('a').color], ['a b', 'jaune']);
});

test('a change still in hand here is not mistaken for one seen elsewhere', () => {
  const me = reader(hl('a'));
  me.get('a').pin = [0.5, 0.5];                   // on glisse la pastille
  me.history.seen(me.list, a => a.id === 'a');    // le store est relu pendant ce temps
  assert.equal(me.save().length, 1);
  me.go('undo'); assert.equal('pin' in me.get('a'), false);
});

test('rétablir une étape qui remplace plusieurs notes retrouve aussi leurs places', () => {
  const history = createHistory();
  const before = ['a', 'b', 'c', 'd'].map(id => ({id}));
  const after = [{id:'x'}, before[2], {id:'z'}];
  history.seen(before);
  history.record(after);
  const back = history.undo(after)!;
  assert.deepEqual(back.list, before);
  assert.equal(back.list[2], before[2]);
  const forward = history.redo(back.list)!;
  assert.deepEqual(forward.list, after);
  assert.equal(forward.list[1], before[2]);
});

test('annuler un lot parcourt les notes un nombre borné de fois et garde les retouches distantes', () => {
  const history = createHistory();
  let reads = 0;
  const all = Array.from({length: 1000}, (_, i) => ({get id(){ reads++; return i; }, note: 'ancienne'}));
  const kept = all.filter((_, i) => i % 2 === 1);
  history.seen(all);
  history.record(kept);
  kept[1].note = 'distante';
  reads = 0;
  const back = history.undo(kept)!;
  assert.ok(reads < 8 * all.length, `${reads} lectures à l’annulation`);
  assert.equal(back.list[3], kept[1]);
  assert.deepEqual(back.list.map(a => a.id), all.map(a => a.id));
  back.list[6].note = 'autre fenêtre';
  reads = 0;
  const forward = history.redo(back.list)!;
  assert.ok(reads < 8 * all.length, `${reads} lectures au rétablissement`);
  assert.equal(forward.list.length, kept.length + 1);
  assert.equal(forward.list[1].note, 'distante');
  assert.deepEqual(forward.list[3], {id:6, note:'autre fenêtre'});
});

test('fermer le lecteur libère les deux sens de l’historique et le dernier état observé', () => {
  const history = createHistory(), list = [{id:'a', note:'papier'}];
  history.seen([]);
  history.record(list);
  list[0].note = 'corrigé';
  history.record(list);
  const current = history.undo(list)!.list;
  assert.equal(current[0].note, 'papier');
  history.clear();
  assert.equal(history.undo(current), null);
  assert.equal(history.redo(current), null);
  assert.equal(history.record([]), null);
});

test('two hundred steps at most', () => {
  const me = reader(hl('a'));
  for (let i = 0; i < 230; i++) { me.get('a').note = 'n' + i; me.save(); }
  let steps = 0; while (me.go('undo')) steps++;
  assert.equal(steps, 200); assert.equal(me.get('a').note, 'n29');
});

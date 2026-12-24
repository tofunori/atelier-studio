#!/usr/bin/env python3
import sys, os, json, time, threading, subprocess
root = os.path.dirname(__file__)
mode = open(root + '/mode').read()
with open(root + '/boots', 'a') as f: f.write(str(os.getpid()) + '\n')
boots = len(open(root + '/boots').readlines())
active_turn = False
goal_reads = 0
resumes = 0
commande = None
if mode == 'commande':
    commande = subprocess.Popen(['sleep', '300'], start_new_session=True)
    open(root + '/commande', 'w').write(str(commande.pid))
lock = threading.Lock()
log = open(root + '/requests', 'a', buffering=1)
def emit(value):
    with lock: print(json.dumps(value), flush=True)
def reply(req, result): emit({'id': req['id'], 'result': result})
def note(method, tid='native', **params): emit({'method': method, 'params': {'threadId': tid, **params}})
def demande_commande(id):
    emit({'id': id, 'method': 'item/commandExecution/requestApproval', 'params': {
        'threadId': 'native', 'turnId': 'turn', 'itemId': 'c%d' % id, 'command': 'touch %d' % id}})
def commande_native(etat, id, processus, tid='native'):
    note('item/' + etat, tid, item={'id': id, 'type': 'commandExecution', 'command': id, 'processId': processus,
        'status': 'inProgress' if etat == 'started' else 'completed'})
# Codex annonce chaque message qu'il lit. Trop ancien, il ne dit pas lequel.
def lu(id): return {'id': 'u', 'type': 'userMessage', **({} if mode == 'ancien' else {'clientId': id})}
def lit(tid, p):
    if 'clientUserMessageId' in p:
        for etat in ['started', 'completed']: note('item/' + etat, tid, turnId='turn', item=lu(p['clientUserMessageId']))
# Une session déjà longue de deux tours.
tours = [{'id': tour, 'status': 'completed', 'items': [lu(id)]} for tour, id in [('first', 'm1'), ('second', 'm2')]]
if mode == 'retour-actif': tours[1]['status'] = 'inProgress'
# Un objectif : Codex enchaîne ses tours natifs de lui-même, tant qu'il est actif.
objectif = {'objective': 'finir', 'status': 'active'}
natif = None
def commence(turn):
    global natif
    natif = turn
    note('turn/started', turn={'id': turn, 'status': 'inProgress'})
def dit(text): note('item/completed', turnId=natif, item={'id': 'm-' + natif + text, 'type': 'agentMessage', 'text': text})
def finit(status='completed'):
    global natif
    turn, natif = natif, None
    note('thread/goal/updated', goal=objectif)
    note('turn/completed', turn={'id': turn, 'status': status})
def enchaine():
    commence('suite')
    dit('Deux')
    if mode == 'objectif':
        objectif['status'] = 'complete'
        finit()
# Codex 0.180.0 tel qu'observé. Un objectif actif travaille seul dès que sa
# session est ouverte ; un message rejoint le tour en cours ; une session pas
# encore rouverte garde un objectif, mais ne sait ni compacter ni s'arrêter.
class Fidele:
    ouverte = False
    tours = 0
    objectif = {'objective': 'finir', 'status': 'active', 'tokenBudget': 500000} if mode == 'fidele-actif' else None
    def actif(self): return self.objectif and self.objectif['status'] == 'active'
    def travaille(self):
        if natif or not self.ouverte or not self.actif(): return
        self.tours += 1
        note('turn/started', 'enfant', turn={'id': 'enfant', 'status': 'inProgress'})
        commence('seul-%d' % self.tours)
        dit('Travail %d' % self.tours)
        if mode == 'fidele-accord':
            emit({'id': 77, 'method': 'item/commandExecution/requestApproval', 'params': {
                'threadId': 'native', 'turnId': natif, 'itemId': 'c', 'command': 'ls', 'availableDecisions': ['accept', 'decline']}})
        elif mode != 'fidele-long': threading.Timer(.06, self.finit).start()
    def finit(self, status='completed'):
        if not natif: return
        if self.tours == 2 and status == 'completed': self.objectif['status'] = 'complete'
        turn, globals()['natif'] = natif, None
        if self.objectif: note('thread/goal/updated', goal=self.objectif)
        note('turn/completed', turn={'id': turn, 'status': status})
        if status == 'completed': threading.Timer(.4 if mode == 'fidele-lent' else .01, self.travaille).start()
    def recoit(self, req, method, p):
        absente = {'id': req.get('id'), 'error': {'message': 'thread not found: native'}}
        if method is None: self.finit()
        elif method == 'thread/resume':
            self.ouverte = True
            reply(req, {'thread': {'id': 'native'}, 'sandbox': {'type': 'readOnly'}})
            self.travaille()
        elif method == 'thread/goal/set' and mode == 'fidele-refus':
            emit({'id': req['id'], 'error': {'message': 'goal objective must not be empty'}})
        elif method == 'thread/goal/set':
            self.objectif = {**(self.objectif or {}), **{k: v for k, v in p.items() if k != 'threadId' and (v or k == 'tokenBudget')}}
            reply(req, {'goal': self.objectif})
            note('thread/goal/updated', goal=self.objectif)
            self.travaille()
        elif method == 'thread/goal/clear':
            self.objectif = None
            reply(req, {'cleared': True})
            note('thread/goal/cleared')
        elif method in ['thread/compact/start', 'turn/start', 'turn/interrupt'] and not self.ouverte: emit(absente)
        elif method == 'thread/compact/start':
            reply(req, {})
            commence('compaction')
            note('item/started', turnId=natif, item={'id': 'k', 'type': 'contextCompaction'})
            note('item/completed', turnId=natif, item={'id': 'k', 'type': 'contextCompaction'})
            self.finit()
        elif method == 'turn/start':
            seul = natif is None
            if seul: commence('message')
            reply(req, {'turn': {'id': natif}})
            dit('Réponse')
            if seul: self.finit()
        elif method == 'turn/interrupt':
            reply(req, {})
            self.finit('interrupted')
        elif 'id' in req: reply(req, {})
fidele = Fidele() if mode.startswith('fidele') else None
for line in sys.stdin:
    req = json.loads(line)
    log.write(json.dumps({'pid': os.getpid(), **req}) + '\n')
    method = req.get('method')
    p = req.get('params', {})
    if fidele and method != 'exit':
        fidele.recoit(req, method, p)
        continue
    if mode == 'ancien' and isinstance(p.get('approvalPolicy'), dict):
        emit({'id': req['id'], 'error': {'code': -32600, 'message': 'Invalid request: unknown variant `granular`, '
            'expected one of `untrusted`, `on-failure`, `on-request`, `never`'}})
        continue
    if method is None:
        if mode == 'trois-accords' and req.get('id') in [71, 72]: demande_commande(req['id'] + 1)
        elif mode == 'trois-accords':
            note('turn/completed', turn={'id': 'turn', 'status': 'completed'})
        if mode in ['human-wait', 'accord-patch', 'sous-agent'] and req.get('id') == 77:
            note('turn/completed', turn={'id': 'turn', 'status': 'completed'})
        continue
    if method == 'initialize':
        if mode == 'init-hang': continue
        if mode == 'slow-init': time.sleep(.12)
        if mode == 'init-fail-first' and boots == 1:
            emit({'id': req['id'], 'error': {'message': 'initialization failed'}})
        else: reply(req, {})
    elif method == 'initialized': pass
    elif method == 'turn/start' and mode.startswith('objectif'):
        commence('turn')
        reply(req, {'turn': {'id': 'turn'}})
        dit('Un')
        finit()
        if mode != 'objectif-creux': threading.Timer(.02, enchaine).start()
    elif method == 'thread/goal/set' and mode.startswith('objectif'):
        objectif['status'] = p.get('status') or 'active'
        reply(req, {'goal': objectif})
        note('thread/goal/updated', goal=objectif)
        # La suite était déjà décidée quand la pause est arrivée : elle la suit de
        # près, quelle que soit la charge de la machine.
        if mode == 'objectif-creux': enchaine()
    elif method == 'turn/steer' and mode.startswith('objectif'):
        if natif is None: emit({'id': req['id'], 'error': {'message': 'no active turn to steer'}})
        elif p['expectedTurnId'] != natif: emit({'id': req['id'], 'error': {'message': 'expected active turn id `x` but found `' + natif + '`'}})
        else: reply(req, {'turnId': natif})
    elif method == 'turn/interrupt' and mode.startswith('objectif'):
        reply(req, {})
        if p['turnId'] == natif: finit('interrupted')
    elif method == 'turn/start' and mode == 'fin-tardive':
        note('turn/completed', turn={'id': 'ancien', 'status': 'completed'})
        time.sleep(.05)
        commence('turn')
        reply(req, {'turn': {'id': 'turn'}})
        dit('Réponse')
        note('turn/completed', turn={'id': 'turn', 'status': 'completed'})
    elif method == 'turn/start' and mode == 'depart-refuse':
        emit({'id': req['id'], 'error': {'message': 'modèle inconnu'}})
    elif method == 'turn/start' and mode == 'meurt':
        commence('turn')
        reply(req, {'turn': {'id': 'turn'}})
        time.sleep(.05)
        sys.exit(1)
    elif method == 'thread/goal/get':
        goal_reads += 1
        if mode == 'goal-store-error' or mode == 'goal-empty-always' or (mode == 'goal-empty-once' and goal_reads == 1):
            message = 'failed to read thread: rollout /tmp/session.jsonl is empty' if mode != 'goal-store-error' else 'failed to read thread: permission denied'
            emit({'id': req['id'], 'error': {'message': message}})
            continue
        reply(req, {'goal': {'objective':'snapshot','status':'active','timeUsedSeconds':10}})
        note('thread/goal/updated', goal={'objective':'newer','status':'paused','timeUsedSeconds':11})
    elif method == 'thread/goal/clear':
        note('thread/goal/cleared')
        reply(req, {})
    elif method == 'never': pass
    elif method == 'late':
        threading.Timer(2.2, lambda req=req: reply(req, 'late')).start()
    elif method == 'exit': sys.exit(1)
    elif method == 'finish-then-exit':
        reply(req, {})
        note('turn/completed', turn={'id': 'turn', 'status': 'completed'})
        sys.exit(0)
    elif method in ['thread/read', 'thread/resume', 'thread/fork'] and mode in ['effacee', 'abimee']:
        raison = 'thread not loaded: ' if method == 'thread/read' else 'no rollout found for thread id '
        if mode == 'abimee': raison = 'failed to read thread: thread-store internal error: failed to read session metadata rollout-'
        emit({'id': req['id'], 'error': {'code': -32600, 'message': raison + p['threadId']}})
    elif method == 'thread/fork':
        rang = next((n for n, tour in enumerate(tours) if tour['id'] == p['lastTurnId']), None)
        if rang is None:
            emit({'id': req['id'], 'error': {'code': -32600, 'message': 'turn not found: ' + p['lastTurnId']}})
            continue
        gardes = tours if mode == 'retour-ancien' else tours[:rang + 1]
        reply(req, {'thread': {'id': 'copie', 'turns': gardes}, 'sandbox': {'type': 'readOnly'}})
    elif method in ['thread/start', 'thread/resume']:
        if method == 'thread/resume':
            resumes += 1
            if mode == 'resume-empty-once' and resumes == 1:
                emit({'id': req['id'], 'error': {'message': 'failed to read session metadata: rollout /tmp/session.jsonl is empty'}})
                continue
        reply(req, {'thread': {'id': 'native'}, 'sandbox': {'type': 'readOnly'}})
    elif method == 'thread/read' and mode == 'retour-refus':
        emit({'id': req['id'], 'error': {'code': -32603, 'message': 'serveur saturé'}})
    elif method == 'thread/read' and mode.startswith('retour'):
        reply(req, {'thread': {'id': p['threadId'], 'turns': tours}})
    elif method == 'thread/read' and mode == 'silent-completed':
        reply(req, {'thread': {'id': 'native', 'turns': [{'id': 'turn', 'status': 'completed', 'items': [{'id':'item-1','type':'agentMessage','text':'OK'},{'id':'item-2','type':'agentMessage','text':'Recovered final'},{'id':'item-3','type':'agentMessage','text':'OK'}]}]}})
    elif method == 'thread/read' and mode == 'turn-hang-read-unavailable':
        continue
    elif method == 'thread/read':
        reply(req, {'thread': {'id': 'native', 'turns': [{'id': 'turn', 'status': 'inProgress'}] if active_turn else []}})
    elif method == 'turn/start':
        turn_thread_id = p.get('threadId', 'native')
        if mode == 'start-delayed':
            def start_later():
                global active_turn
                active_turn = True
                note('turn/started', turn_thread_id, turn={'id': 'turn', 'status': 'inProgress'})
            threading.Timer(.25, start_later).start()
            continue
        active_turn = True
        note('turn/started', turn_thread_id, turn={'id': 'turn', 'status': 'inProgress'})
        lit(turn_thread_id, p)
        if mode == 'start-rpc-hang': continue
        reply(req, {'turn': {'id': 'turn', 'status': 'inProgress'}})
        if mode == 'goal-first-turn': note('thread/goal/updated', goal={'objective':'first turn','status':'active'})
        if mode.startswith('turn-hang'): continue
        if mode == 'turn-failed':
            note('error', error={'message': 'quota atteint'}, willRetry=False)
            note('turn/completed', turn_thread_id, turn={'id': 'turn', 'status': 'failed', 'error': {'message': 'quota atteint'}})
            continue
        if mode == 'flux-casse':
            note('item/agentMessage/delta', itemId='m1', delta='Un déb')
            note('error', willRetry=True, error={'message': 'Reconnecting... 1/5',
                'codexErrorInfo': {'responseStreamDisconnected': {'httpStatusCode': None}}})
            note('item/agentMessage/delta', itemId='m2', delta='Un début')
            note('item/completed', item={'id': 'm2', 'type': 'agentMessage', 'text': 'Un début entier.'})
            note('turn/completed', turn={'id': 'turn', 'status': 'completed'})
            continue
        # Une première réponse laisse tourner un serveur. La suivante travaille.
        if mode == 'laisse-tourner':
            commande_native('started', 'serveur', '9')
            mode = 'sous-agent-long'
            note('turn/completed', turn={'id': 'turn', 'status': 'completed'})
            continue
        # Un sous-agent a sa session ; son tour dit de quelle réponse il vient.
        if mode.startswith('sous-agent'):
            note('turn/started', 'enfant', turn={'id': 'tour-enfant', 'rootTurnId': 'turn', 'status': 'inProgress'})
            if mode == 'sous-agent-long':
                for etat in ['started', 'completed']: commande_native(etat, 'finie', '1')
                commande_native('started', 'calcul', '2')
                commande_native('started', 'calcul-enfant', '3', 'enfant')
                continue
        if mode in ['accord-patch', 'sous-agent']:
            qui, tour = ('enfant', 'tour-enfant') if mode == 'sous-agent' else ('native', 'turn')
            note('item/started', qui, turnId=tour, item={'id': 'p', 'type': 'fileChange', 'status': 'inProgress', 'changes': [
                {'path': '/tmp/neuf.md', 'kind': {'type': 'add'}, 'diff': 'bonjour\n'}]})
            emit({'id': 77, 'method': 'item/fileChange/requestApproval', 'params': {
                'threadId': qui, 'turnId': tour, 'itemId': 'p', 'reason': None, 'grantRoot': None}})
            continue
        if mode == 'trois-accords':
            demande_commande(71)
            continue
        if mode == 'human-wait':
            emit({'id':77,'method':'item/tool/requestUserInput','params':{'threadId':'native','turnId':'turn','questions':[]}})
            continue
        if mode == 'child-complete':
            emit({'method':'codex/event/task_complete','params':{'msg':{'turn_id':'child'}}})
            continue
        note('item/agentMessage/delta', turn_thread_id, delta='OK')
        note('item/completed', turn_thread_id, item={'id': 'm', 'type': 'agentMessage', 'text': 'OK'})
        if mode == 'silent-completed': continue
        if mode == 'legacy-final-missing':
            emit({'method':'codex/event/task_complete','params':{'msg':{'turn_id':'turn','last_agent_message':'Recovered legacy final'}}})
            continue
        if mode in ['legacy-complete', 'legacy-and-native']:
            emit({'method':'codex/event/task_complete','params':{'msg':{'turn_id':'turn','last_agent_message':'OK'}}})
            if mode == 'legacy-complete': continue
        note('turn/completed', turn_thread_id, turn={'id': 'turn', 'status': 'completed'})
    elif method == 'turn/steer':
        refus = None
        if mode == 'turn-hang-review': refus = 'cannot steer a review turn'
        elif p.get('expectedTurnId') != 'turn':
            refus = 'expected active turn id `' + p.get('expectedTurnId', '') + '` but found `turn`'
        elif not active_turn: refus = 'no active turn to steer'
        if refus: emit({'id': req['id'], 'error': {'code': -32600, 'message': refus}})
        else:
            reply(req, {'turnId': 'turn'})
            if mode == 'turn-hang-lit': lit('native', p)
    elif method == 'turn/interrupt':
        if mode == 'turn-hang-no-ack': continue
        reply(req, {})
        if mode == 'turn-hang-ack-only': continue
        note('turn/completed', p['threadId'], turn={'id': p['turnId'], 'status': 'interrupted'})
    elif 'id' in req: reply(req, {'pid': os.getpid(), 'method': method})
if commande: commande.kill()

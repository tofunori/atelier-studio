#!/usr/bin/env python3
"""Un CLI Claude d'essai : il juge, demande et prend les messages comme le vrai
(2.1.357, sondé le 2026-12-23).

Le message de la personne est le programme de la réponse, une liste d'étapes. Une
étape est un outil, `["Read", "/dehors/a"]`, ou plusieurs demandés ensemble,
`[["Read", …], ["Read", …]]`. `["dit", texte]` écrit un texte, `["attend", nom]`
attend que l'essai crée ce fichier, `["echec", raison]` est un refus du modèle.
Un message reçu pendant une réponse y entre après un outil ; sinon il ouvre la
suivante, même après un échec ou un Stop.

Chaque ligne reçue est notée dans `requests`, chaque message pris dans `pris`. Le
fichier `mode` choisit une variante : `ancien` ne connaît ni `apply_flag_settings`
ni `cancel_async_message`, `sans-auto` a un modèle sans mode Auto.
"""
import itertools, json, os, re, sys, threading, time

root = os.path.dirname(__file__)
variante = open(root + '/mode').read()
projet = os.getcwd()
args = sys.argv[1:]
lance = args[args.index('--permission-mode') + 1]
complet = '--dangerously-skip-permissions' in args
log = open(root + '/requests', 'a', buffering=1)
sortie, change = threading.Lock(), threading.Condition()
regles = {'session': [], 'hote': []}
dossiers = {'session': [], 'hote': []}
reponses, ouvertes = {}, set()
file, pris, occupe = [], [], False
lignes, outils = itertools.count(1), itertools.count(1)
arret = False
avant_plan = None


def emit(value):
    with sortie: print(json.dumps(value), flush=True)


def prend(message):
    """Le message entre dans la session. Le CLI le redit à la ligne suivante."""
    pris.append(message)
    with open(root + '/pris', 'a') as f: f.write(json.dumps(message['message']['content'][0]['text']) + '\n')


def inscrit(role, contenu, **reste):
    """Une ligne de la session."""
    while pris: emit({**pris.pop(0), 'isReplay': True})
    emit({'type': role, 'uuid': 'ligne-%d' % next(lignes), 'message': {'role': role, 'content': contenu}, **reste})


def lisible(m): return 'default' if m == 'manual' else m


mode = lisible(lance)
if mode == 'auto' and variante == 'sans-auto': mode = 'default'


def passe(nouveau):
    """Comme le vrai : tout changement s'annonce, sauf si rien ne change."""
    global mode, avant_plan
    nouveau = lisible(nouveau)
    if nouveau == 'auto' and variante == 'sans-auto': nouveau = 'default'
    if nouveau == mode: return
    avant_plan = mode if nouveau == 'plan' else None
    mode = nouveau
    emit({'type': 'system', 'subtype': 'status', 'status': None, 'permissionMode': mode})


def couvre(regle, outil, cible):
    nom, _, contenu = regle.partition('(')
    if not contenu: return nom == outil or nom.endswith('*') and outil.startswith(nom[:-1])
    contenu = re.sub(r'\\([\\()])', r'\1', contenu[:-1])
    if outil == 'Read': contenu = re.sub(r'\\([\\()])', r'\1', contenu)[1:]
    fini = contenu.endswith('*')
    return nom == outil and (cible.startswith(contenu.rstrip('*')) if fini else cible == contenu)


def permis(outil, cible):
    if outil == 'ExitPlanMode': return False
    if '/.claude/' in cible: return False
    if mode == 'bypassPermissions' or outil == 'EnterPlanMode': return True
    if any(couvre(r, outil, cible) for liste in regles.values() for r in liste): return True
    dedans = any(cible.startswith(d + '/') for liste in dossiers.values() for d in [projet, *liste])
    if outil == 'Read': return dedans
    if outil == 'Write': return dedans and mode in ('acceptEdits', 'auto')
    return mode == 'auto'


def propose(outil, cible):
    dossier = os.path.dirname(cible)
    if outil == 'ExitPlanMode' or '/.claude/' in cible: return None
    if outil == 'Read':
        glob = '/' + re.sub(r'([\\()])', r'\\\1', dossier) + '/**'
        return [{'type': 'addRules', 'rules': [{'toolName': 'Read', 'ruleContent': glob}], 'behavior': 'allow', 'destination': 'session'}]
    if outil == 'Write':
        change_mode = [{'type': 'setMode', 'mode': 'acceptEdits', 'destination': 'session'}] if mode == 'default' else []
        dehors = [] if cible.startswith(projet + '/') else [{'type': 'addDirectories', 'directories': [dossier], 'destination': 'session'}]
        return change_mode + dehors
    regle = {'toolName': outil, **({'ruleContent': cible} if outil == 'Bash' else {})}
    return [{'type': 'addRules', 'rules': [regle], 'behavior': 'allow', 'destination': 'localSettings'}]


def applique(changements):
    for c in changements or []:
        if c['type'] == 'setMode': passe(c['mode'])
        elif c['type'] == 'addDirectories': dossiers['session'] += c['directories']
        elif c['type'] == 'addRules':
            for r in c['rules']:
                contenu = r.get('ruleContent')
                regles['session'].append(r['toolName'] + (f"({re.sub(r'([()])', lambda m: chr(92) + m[1], contenu.replace(chr(92), chr(92) * 2))})" if contenu else ''))


def finit(id, outil, verdict):
    ok = verdict['behavior'] == 'allow'
    if ok:
        if outil == 'EnterPlanMode': passe('plan')
        retour = avant_plan or 'default'
        applique(verdict.get('updatedPermissions'))
        if outil == 'ExitPlanMode' and mode == 'plan': passe(retour)
    inscrit('user', [{'type': 'tool_result', 'tool_use_id': id, 'is_error': not ok, 'content': 'fait' if ok else verdict['message']}])


def etape(demandes):
    voulus = [('t%d' % next(outils), outil, cible) for outil, cible in demandes]
    inscrit('assistant', [{'type': 'tool_use', 'id': id, 'name': outil, 'input': {'command' if outil == 'Bash' else 'file_path': cible}} for id, outil, cible in voulus])
    demandes = []
    for id, outil, cible in voulus:
        if permis(outil, cible):
            finit(id, outil, {'behavior': 'allow'})
            continue
        with change: ouvertes.add('req-' + id)
        demandes.append((id, outil))
        demande = {'subtype': 'can_use_tool', 'tool_name': outil, 'display_name': outil, 'tool_use_id': id,
            'input': {'plan': cible} if outil == 'ExitPlanMode' else {'command' if outil == 'Bash' else 'file_path': cible}}
        if propositions := propose(outil, cible): demande['permission_suggestions'] = propositions
        if outil == 'ExitPlanMode' and variante != 'sans-auto': demande['auto_mode_offered'] = True
        emit({'type': 'control_request', 'request_id': 'req-' + id, 'request': demande})
    for id, outil in demandes:
        with change:
            change.wait_for(lambda: 'req-' + id in reponses or arret)
            if arret: return
            ouvertes.discard('req-' + id)
        finit(id, outil, reponses['req-' + id])
    with change:
        while file: prend(file.pop(0))


def repond(message):
    prend(message)
    emit({'type': 'system', 'subtype': 'init', 'session_id': '0199aaaa-bbbb-4ccc-8ddd-eeeeffff0000', 'permissionMode': mode,
        'tools': ['Bash', 'Read', 'Write', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode'], 'mcp_servers': [{'name': 'mon serveur', 'status': 'pending'}]})
    fin = {'subtype': 'success', 'is_error': False, 'result': 'fini'}
    for quoi in json.loads(message['message']['content'][0]['text']):
        if quoi[0] == 'dit': inscrit('assistant', [{'type': 'text', 'text': quoi[1]}])
        elif quoi[0] == 'attend':
            while not (arret or os.path.exists(root + '/' + quoi[1])): time.sleep(.01)
        elif quoi[0] == 'echec':
            fin.update(is_error=True, result='API Error: ' + quoi[1])
            inscrit('assistant', [{'type': 'text', 'text': fin['result']}], error='unknown', is_api_error_message=True)
            break
        else: etape(quoi if isinstance(quoi[0], list) else [quoi])
        if arret:
            inscrit('user', [{'type': 'text', 'text': '[Request interrupted by user]'}])
            fin = {'subtype': 'error_during_execution', 'is_error': True, 'errors': ['[Request interrupted by user]']}
            break
    emit({'type': 'result', **fin, 'session_id': '0199aaaa-bbbb-4ccc-8ddd-eeeeffff0000', 'usage': {'input_tokens': 1, 'output_tokens': 1}, 'num_turns': 1})


def travaille():
    global arret, occupe
    while True:
        with change:
            occupe = arret = False
            change.notify_all()
            change.wait_for(lambda: file)
            occupe, message = True, file.pop(0)
        repond(message)


def commande(id, demande):
    global arret
    def rend(ok, valeur): emit({'type': 'control_response', 'response': {'subtype': 'success', 'request_id': id, 'response': valeur} if ok else {'subtype': 'error', 'request_id': id, 'error': valeur}})
    quoi = demande['subtype']
    if quoi == 'apply_flag_settings' and variante != 'ancien':
        permissions = demande['settings']['permissions']
        regles['hote'], dossiers['hote'] = permissions['allow'], permissions['additionalDirectories']
        rend(True, {})
    elif quoi == 'set_permission_mode':
        voulu = demande['mode']
        if voulu == 'bypassPermissions' and not complet: rend(False, 'bypass_not_launched')
        elif voulu == 'auto' and variante == 'sans-auto': rend(False, 'auto_mode_model')
        else:
            passe(voulu)
            rend(True, {'mode': mode})
    elif quoi == 'interrupt':
        with change:
            for ouverte in ouvertes: emit({'type': 'control_cancel_request', 'request_id': ouverte})
            arret = occupe
            change.notify_all()
        rend(True, {'still_queued': []})
    elif quoi == 'cancel_async_message' and variante != 'ancien':
        with change:
            attend = next((m for m in file if m['uuid'] == demande['message_uuid']), None)
            if attend: file.remove(attend)
        rend(True, {'cancelled': attend is not None, 'message_uuid': demande['message_uuid']})
    else: rend(False, 'unsupported')


threading.Thread(target=travaille, daemon=True).start()
for ligne in sys.stdin:
    message = json.loads(ligne)
    if message['type'] == 'user':
        with change:
            file.append(message)
            change.notify_all()
    # Noté une fois dans la file : un essai qui l'y lit peut compter dessus.
    log.write(ligne)
    if message['type'] == 'control_request': commande(message['request_id'], message['request'])
    elif message['type'] == 'control_response':
        with change:
            reponses[message['response']['request_id']] = message['response']['response']
            change.notify_all()
# Son entrée fermée, il finit ce qu'il a reçu.
with change: change.wait_for(lambda: not occupe and not file)

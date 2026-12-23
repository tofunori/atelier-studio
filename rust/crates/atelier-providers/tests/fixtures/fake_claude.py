#!/usr/bin/env python3
"""Un CLI Claude d'essai : il juge et demande comme le vrai (2.1.357, sondé le 2026-12-23).

Le message de la personne est le programme de la réponse, une liste d'étapes. Une
étape est un outil, `["Read", "/dehors/a"]`, ou plusieurs demandés ensemble,
`[["Read", …], ["Read", …]]`. Chaque ligne reçue est notée dans `requests`.
Le fichier `mode` choisit une variante : `ancien` ne connaît pas
`apply_flag_settings`, `sans-auto` a un modèle sans mode Auto.
"""
import json, os, re, sys, threading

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
arret = False
avant_plan = None


def emit(value):
    with sortie: print(json.dumps(value), flush=True)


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
    emit({'type': 'user', 'message': {'role': 'user', 'content': [{'type': 'tool_result', 'tool_use_id': id, 'is_error': not ok, 'content': 'fait' if ok else verdict['message']}]}})


def etape(n, outils):
    ids = [f't{n}-{i}' for i in range(len(outils))]
    emit({'type': 'assistant', 'message': {'role': 'assistant', 'content': [{'type': 'tool_use', 'id': id, 'name': outil, 'input': {'command' if outil == 'Bash' else 'file_path': cible}} for id, (outil, cible) in zip(ids, outils)]}})
    demandes = []
    for id, (outil, cible) in zip(ids, outils):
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


def repond(texte):
    emit({'type': 'system', 'subtype': 'init', 'session_id': '0199aaaa-bbbb-4ccc-8ddd-eeeeffff0000', 'permissionMode': mode,
        'tools': ['Bash', 'Read', 'Write', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode'], 'mcp_servers': [{'name': 'mon serveur', 'status': 'pending'}]})
    for n, quoi in enumerate(json.loads(texte)):
        etape(n, quoi if isinstance(quoi[0], list) else [quoi])
        if arret: break
    emit({'type': 'result', 'subtype': 'error_during_execution' if arret else 'success', 'is_error': arret, 'result': 'fini',
        'session_id': '0199aaaa-bbbb-4ccc-8ddd-eeeeffff0000', 'usage': {'input_tokens': 1, 'output_tokens': 1}, 'num_turns': 1})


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
            arret = True
            change.notify_all()
        rend(True, {'still_queued': []})
    else: rend(False, 'unsupported')


for ligne in sys.stdin:
    log.write(ligne)
    message = json.loads(ligne)
    if message['type'] == 'user':
        threading.Thread(target=repond, args=(message['message']['content'][0]['text'],), daemon=True).start()
    elif message['type'] == 'control_request': commande(message['request_id'], message['request'])
    elif message['type'] == 'control_response':
        with change:
            reponses[message['response']['request_id']] = message['response']['response']
            change.notify_all()

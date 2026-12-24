# Contrat du harnais agentique Atelier

> Livré par le plan 025. Le plan 020 consomme ce contrat pour la présentation
> (ActivityGroup, ResultCapsule) et ne doit PAS modifier le protocole. S'il
> manque un champ, créer un plan de protocole séparé.
>
> Version de protocole Codex vérifiée : **codex-cli 0.142.5**, schéma généré le
> 2026-07-10 via `codex app-server generate-json-schema --experimental` (tmpdir,
> jamais vendoré). À chaque mise à jour du CLI : régénérer, comparer à la
> matrice, mettre à jour les fixtures minimales des tests.

## Vocabulaire contraignant

- **Thread** : conversation durable Atelier, possiblement reprise chez un provider.
- **Turn** : unité d'exécution agentique — commence avec un prompt normal ou un
  prompt dépilé de la queue, finit par exactement un terminal `done` ou `error`.
- **Steer** : message utilisateur pris par l'agent dans le turn actif.
  `messageId` propre, `turnId` du turn actif, AUCUN nouveau snapshot Git ni
  ledger turn, et JAMAIS de nouveau turn.
- **Message en attente** : tout message envoyé pendant un turn. Journalisé et
  visible tout de suite dans le turn actif, puis pris en route (steer) ou
  tour suivant. Un fil n'a jamais deux turns ouverts.
- **Item** : action interne d'un turn (raisonnement, commande, patch, outil MCP,
  sous-agent, interaction…), identifiée par `itemId` unique dans le turn.
- **Durable event** : nécessaire pour reconstruire le transcript final.
- **Ephemeral event** : delta/heartbeat/progrès compactable au reload.
- **Semantic replay parity** : après redémarrage, le transcript contient les
  mêmes demandes, réponses, outils finaux, sorties, erreurs, diffs, usage et
  interactions — pas les animations ni chaque delta.

## Métadonnées communes (schema v1)

Tout événement sidecar durable porte :

```ts
type HarnessEventMeta = {
  schemaVersion: 1;
  eventId: string;          // UUID Atelier, idempotence WS/journal
  provider: string;
  threadId: string;
  turnId: string;           // id universel Atelier, créé par le sidecar AVANT l'appel provider
  messageId?: string;       // chaque message user (normal, steer, queue) — généré frontend (clientMessageId)
  itemId?: string;          // commande/tool/patch/interaction
  nativeThreadId?: string;  // session/thread provider si disponible
  nativeTurnId?: string;    // turn Codex natif si disponible
  sequence: number;         // monotone par thread, attribué par UN SEUL sérialiseur sidecar
  ts: number;
  durable: boolean;
  origin: "provider" | "atelier" | "legacy-import";
};
```

Règles :

1. `turnId` universel créé côté sidecar avant l'appel provider — jamais dépendant
   d'un id natif.
2. `nativeTurnId` Codex ajouté dès `turn/started` — ne remplace jamais `turnId`.
3. `messageId` généré par le frontend (`clientMessageId`), transmis à Codex via
   `clientUserMessageId` (TurnStartParams).
4. `sequence` attribué par un seul sérialiseur par thread (sidecar). Jamais
   calculé dans React ni via un index de tableau.
5. `eventId + sequence` rendent reconnexion et replay idempotents.
6. Ancien événement sans metadata = lisible en `origin:"legacy-import"` avec
   identité synthétique stable ; ne fait jamais planter un historique.
7. Durables : `user`, `text`, `thinking`, `tool_update`, `edit`, `todos`, `goal`,
   `interaction`, `done`, `error`. Éphémères (durable:false possibles) :
   `delta`, `thinking_delta`, `thinking_live`, `stream_set`, `thinking_set`,
   `streaming`, `started`, `heartbeat`, `drafting`, `usage`.

## Événement interactif générique

```ts
type HarnessInteractionEvent = {
  kind: "interaction";
  requestId: string;
  interactionType: "approval" | "user_input" | "mcp_elicitation";
  title: string;
  detail?: string;
  fields?: Array<{
    id: string;
    question: string;
    header?: string;
    options?: Array<{ label: string; description?: string }>;
    allowOther?: boolean;
    secret?: boolean;
  }>;
  state: "pending" | "answered" | "declined" | "expired";
  answerSummary?: string;   // JAMAIS de valeur secrète ici
};
```

Les valeurs marquées secrètes circulent uniquement dans le message WS de
réponse ; jamais dans AgentEvent, journal, logs ou notifications.

## Formes protocolaires Codex vérifiées (0.142.5)

- `AskForApproval` : `untrusted | on-failure | on-request | never` (+ granular).
- `SandboxMode` : `read-only | workspace-write | danger-full-access`.
- `CollaborationMode` : `{mode:"plan"|"default", settings:{model, reasoning_effort?, developer_instructions?}}`
  — `settings.model` requis : le mode Plan fournit un settings réel.
- `TurnStartParams` inclut `approvalPolicy`, `sandboxPolicy`, `collaborationMode`,
  `clientUserMessageId`, `model`, `effort`, `input`, `threadId`.
- Server requests relayables : `item/commandExecution/requestApproval`,
  `item/fileChange/requestApproval`, `item/tool/requestUserInput`
  (`{threadId,turnId,itemId,questions[{id,header,question,isOther,isSecret,options}],autoResolutionMs?}`),
  `mcpServer/elicitation/request` (`{serverName,threadId,turnId}` ⊕ mode
  `form`/`openai/form`/url), `item/permissions/requestApproval`,
  `item/tool/call` (dynamic tool client — Atelier n'en déclare aucun →
  interaction/erreur explicite `unsupported`).

## Politique de permissions Codex

| Mode Atelier | sandbox | approvalPolicy | collaborationMode |
|---|---|---|---|
| Full access (`bypassPermissions`) | `danger-full-access` | `never` | `default`/omis |
| Accept edits (`acceptEdits`) | `workspace-write` | `on-request` | `default`/omis |
| Ask (`default`) | `workspace-write` | `untrusted` | `default`/omis |
| Plan (`plan`) | `read-only` | `never` | `{mode:"plan", settings}` réel |
| **Mode inconnu** | `read-only` | `on-request` | omis + diagnostic visible |

Jamais de retombée silencieuse sur Full access. Reviewer/auto-review :
read-only explicite. `additionalDirectories` writable seulement si le mode
autorise l'écriture.

## Matrice provider × événement

Colonnes : source native → méthode/notification ; durable ; terminal ; ids
natifs ; payload UI (AgentEvent) ; reload ; permission/interactivité ; fallback
legacy.

_(matrice remplie tranche par tranche — voir sections ci-dessous)_

### user prompt / steer / message en attente (2026-12-22)

Le runtime est l'unique autorité : `turnId` créé AVANT l'appel provider,
`messageId` = `clientMessageId` du frontend, bulle user émise par le serveur
(`origin:"atelier"`) et dédupliquée côté client par `messageId`.

Deux appels, sans recouvrement, dans `Provider` :

- `send` ouvre TOUJOURS un turn et ne rend la main qu'à sa fin ;
- `steer` n'en ouvre JAMAIS : `Taken` (pris dans le turn actif), `NoTurn`
  (aucun turn ouvert côté agent, à retenter), `Closed` (ce turn ne prendra rien :
  agent sans cette capacité, relecture ou compaction Codex).

Vie d'un message (`send.rs`, `send/pendant.rs`, `HarnessThread`) :

1. Les envois d'un même fil passent un par un (`HarnessManager::entrer`).
   Fil libre : un turn s'ouvre.
2. Fil occupé : le message est journalisé dans le turn actif et prend place
   dans la file du fil (`HarnessThread::attendre`). L'ordre d'envoi est tenu.
3. Le premier de la file est proposé à l'agent (`steer`), sauf `mode:"queue"`
   et les messages entre agents, qui attendent toujours leur propre turn.
   `Taken` : reçu `completed` et annotation `__steered`.
4. Turn terminé sans l'avoir pris : il ouvre le turn suivant. Son événement
   `user` est journalisé de nouveau, même `messageId`, dans ce turn ; à la
   relecture, seule la dernière place compte (`materialize_events`).
5. Stop annule le turn actif ET tous les messages en attente, pas ceux
   envoyés après lui (drapeau par message, `suivre_l_arret`).

### session native disparue

Claude Code efface ses transcripts après 30 jours, un rollout Codex peut être
archivé, un fichier de session supprimé. Le provider répond
`SendResult::session_gone` SANS émettre de terminal. Le runtime oublie cette
session, en ouvre une neuve avec l'historique visible du fil en tête du
message, et pose l'annotation `__session-restored`. Même règle pour un fil sans
session mais avec un historique.

Une session se lie au fil dès son ouverture (`SendRequest::lier_session`),
jamais seulement à la fin : un turn coupé net se reprend. Un turn qui n'est
plus celui du fil n'écrit plus rien sur la fiche du fil (`send/cloture.rs`).

### fin d'un turn (2026-12-23)

Un seul terminal, lu au même endroit pour tous les agents
(`send/fin.rs::lire`). Trois issues, jamais devinées au texte :

| Issue | Événement | À l'écran |
|---|---|---|
| réussie | `done` | rien de plus que la réponse |
| arrêtée à la demande | forme de l'agent + `stopped:true` (`ok:false` sur un `done`) | rien : ni erreur, ni étiquette, ni alerte iPhone |
| en échec | `error`, `message` = la raison en une phrase, `stopped:false` | une ligne d'échec |
| coupée par la fin d'Atelier | `error` + `cause:"app_closed"`, `stopped:false` | une ligne d'échec, sans durée : on ne sait pas quand le travail a cessé |

« À la demande » = un Stop a été donné ET le journal s'écrit : une panne de
disque lève le même drapeau sans être un Stop.

Toute fin porte `stopped`, `projectRoot`, `filesChanged`, `fileStats`,
`checkpoint` et, s'il est connu, `usage`. Un turn arrêté ou en échec referme
d'abord ses outils, et les sous-agents de Claude, en `interrupted`
(`HarnessThread::terminal`). Après une réussite, seul Codex peut laisser une
commande ou un sous-agent au travail : son issue reste inconnue.

### l'échec se dit (2026-12-23)

Une même cause, les mêmes mots chez les six agents
(`atelier-providers/src/failure_text.rs`, vérifié par `failure_tests.rs`). La
première ligne est la phrase à lire, avec ce que la personne peut faire ; ce qui
suit un saut de ligne est le détail technique, replié par l'interface.

| Cause | Phrase |
|---|---|
| programme absent | `not_started` : où l'installer, puis « Revérifier » |
| dossier du projet disparu | `working_dir`, vérifié avant de lancer l'agent : un programme lancé dans un dossier absent passe pour introuvable |
| sorti sans finir | `exited` : son code ou le signal, puis ses derniers mots |
| muet, ou demande sans réponse | `silent`, `no_reply` |
| fini sans rien dire | `empty` |
| connexion à refaire | la commande à lancer (`codex login`, `kimi login`…) |

« Ses derniers mots » (`LastWords`) = au plus 12 lignes de 300 caractères, dites
dans les 5 dernières secondes sur sa sortie d'erreur, clés masquées, lues
seulement quand il est sorti sans finir. Le reste de cette sortie ne va ni au
fil ni au journal.

### Stop

- `interrupt {threadId, turnId?}` : avec `turnId`, l'ordre ne vaut que pour ce
  turn. Donné hors ligne, il part au retour de la connexion et n'arrête jamais
  le turn suivant.
- Un agent s'arrête en finissant ses propres commandes, qui vivent hors de son
  groupe : `SIGTERM`, 3 s, puis `SIGKILL` (`agent_groups.rs`). Exception :
  `codex app-server` meurt au `SIGTERM` sans rien refermer ; on ferme son entrée
  standard d'abord (`Provider::close`).
- Un agent ACP qui ne confirme pas l'arrêt en 10 s : `session/close` (2 s),
  puis son processus est arrêté s'il ne sert aucun autre turn. Sinon la réponse
  se ferme avec une annotation `__notice` qui le dit.
- Un turn ACP ou Claude totalement muet est coupé après 10 min
  (`turn_idle.rs`), jamais pendant qu'une personne est attendue ou qu'un outil
  est ouvert : un calcul long ne dit rien.

### Atelier s'arrête ou plante pendant une réponse

- `SIGTERM` (`fermeture.rs`) : plus aucun envoi n'est accepté, chaque turn écrit
  sa fin, puis tous les agents sont arrêtés.
- Processus tué : `agent-groups/<pid>.json` nomme les agents en marche. Le
  serveur suivant arrête ceux d'un serveur mort (pid ET heure de départ
  vérifiés), puis referme les turns que les reçus disent ouverts
  (`send/coupure.rs`) : outils `interrupted`, cartes `expired`, fin `app_closed`.
  Rien n'est refermé tant qu'une autre instance vivante tient les reçus.
- Un message que l'agent n'a jamais lu (Stop ou coupure) est noté dans la fiche
  du fil (`messagesNonLus`, des identifiants, jamais du texte) et remis au turn
  suivant.
- Une réponse à une carte que plus personne n'attend n'est remise à personne :
  le client reçoit l'état final de la carte (`interactions.rs`).

### refus d'une demande

Toute réponse `type:"error"` porte `requestType`, `requestId`, `threadId`,
`clientMessageId`. Limites : 8 Mio par demande, 64 Mio pour `saveImage`. Au-delà,
`REQUEST_TOO_LARGE` et une phrase, sans couper la connexion. `saveImage` a sa
propre file : elle n'attend ni ne retient aucune conversation, et `imageSaved`
rend le `requestId` reçu.

### text / delta, thinking / delta

| Événement | Claude | Codex | durable | reload |
|---|---|---|---|---|
| `delta` | `stream_event`/`text_delta` | `item/agentMessage/delta` ; `stream_set` et `thinking_set` reprennent le texte en direct depuis son début | non | compacté (texte final seul) |
| `text` | bloc `text` d'un message `assistant` (N blocs possibles par turn) | `item/completed` `agentMessage` (1 par message) | oui | rejoué |
| `thinking_delta` | `stream_event`/`thinking_delta` | — | non | compacté |
| `thinking` | bloc `thinking` d'un `assistant` | `item/completed` `reasoning` | oui | rejoué |

Le direct, l'historique reçu en retard et la réouverture donnent la même
lecture (`src/lib/harnessEvents.ts`) :

- le texte final d'une pensée ou d'une réponse remplace son texte en direct à la
  même place, une seule fois ;
- un état plus ancien (`meta.sequence`) d'une rangée déjà à jour est ignoré ;
- un événement manqué s'insère à son rang, sans déplacer ce qui se lit ;
- les titres de raisonnement (`__thinking-step`) ne s'affichent pas quand la
  pensée les contient déjà. L'iPhone s'en sert : le serveur les émet toujours.

### commandes, outils, patchs, MCP

Contrat commun `tool_update` : `{id, name, detail?, input?, source?, status
(running|completed|failed|interrupted), output, exitCode?, truncated?,
outputLength?, durationMs?}` — identité d'item `(turnId, itemId)`. Bornes :
sortie 64 KiB (+`truncated`/`outputLength`), input 16 KiB (aperçu) ; jamais
d'env complet, credentials ou stderr global (seule exception : les derniers
mots d'un agent qui sort sans finir, voir « L'échec se dit »). Un `tool_use` sans résultat au
terminal passe `interrupted` — jamais running éternel au reload.
À la relecture, un outil garde la place et l'heure (`startedAt`) de son premier
état, avec le contenu du dernier.

| Événement | Claude (Agent SDK) | Codex (app-server) | reload |
|---|---|---|---|
| outil running | bloc `tool_use` d'un `assistant` → tool_update running | `item/started` (commandExecution, mcpToolCall, webSearch…) | dernier état seul |
| outil terminé | bloc `tool_result` du message `user` suivant (contenu string/blocs normalisé, `is_error`→failed) | `item/updated`/`item/completed` + `outputDelta` agrégés | rejoué (dernier état) |
| édition | tool_use Edit/Write/NotebookEdit → tool_update + événement `edit` APRÈS succès (les deux) | `item/completed` fileChange → `edit` | rejoués |
| patch | n/a | `item/fileChange/patchUpdated`/`outputDelta` → tool_update apply_patch | dernier état |
| MCP | nom exact `mcp__<server>__<tool>` conservé, `source:"mcp"` | `item/*` mcpToolCall + `progress`, `source:"mcp"` | dernier état |
| résultat orphelin | tool_result sans tool_use connu → item diagnostique `unknown` (pas de crash) | n/a | conservé |
| enrichissement | `edit` enrichi ±lignes (git numstat) par le routeur, SÉRIALISÉ avant le done | idem | valeurs enrichies |

### images d'un message

`displayEvent.imagePaths` liste TOUTES les images d'un message, chemins absolus ;
c'est par elles que la bulle les montre après une réouverture. `inputs` ne porte
que celles que l'agent sait lire (pas le SVG). Un message ne part pas tant
qu'une de ses images n'est pas enregistrée. `imageUrl` est un aperçu en mémoire,
jamais journalisé.

### usage, goal, todos, compact, interrupt, done, error, heartbeat

| Événement | Claude | Codex | durable / notes |
|---|---|---|---|
| usage | `assistant.usage` (contexte cumulé) + message `result` (output/cost/turns) porté par `done.usage` | `thread/tokenUsage/updated` (agrégé, porté par done) | usage indexé par thread + turn (meta.turnId) |
| goal | /goal texte natif CLI | `thread/goal/updated`/`cleared` → relais broadcast HORS turn (événement global documenté) | durable |
| todos | n/a | `turn/plan/updated` → `todos` | dernier état seul |
| compact | `system/compact_boundary` → chip `__compacted` | `codexCompact` → chip | frontière visible |
| /clear | session native NEUVE, MÊME chat : frontière `__session-cleared` dans le journal, pour tous les agents (voir « commandes / ») | idem | transcript conservé |
| interrupt | `q.interrupt()` → `result` (ok:false) | `turn/interrupt` → `turn/completed interrupted` → done ok:false | un seul terminal ; interactions pendantes déclinées AVANT |
| done | message `result` (`subtype==="success"`) | `turn/completed` | terminal unique par turn (harnais) |
| error | catch/filet `!sawTerminal` | `turn/completed failed` = SEUL terminal ; une notification `error` mid-turn est un diagnostic NON-terminal (classifyCodexError, durcissement post-025) ; filet resetServerState | terminal unique — jamais avant turn/completed |
| heartbeat | `note` : ce que l'agent attend (« Modèle surchargé, nouvel essai 2/10 dans 5 s », « Compacte le contexte ») ; `note:""` l'efface | idem, et un battement sans `note` | éphémère, jamais journalisé |
| drafting | `{tool, path?}` : l'agent écrit encore les arguments d'un outil | n/a | éphémère, jamais journalisé |

Une note prend la place de l'étiquette de la ligne vivante, jamais celle d'un
outil en marche. Elle se montre après 200 ms, s'efface au premier événement
affiché de sa conversation, et se redit à une page qui revient
(`threadEventStore.ts`, `HarnessThread::redire`).

### interactions (approval, user input, elicitation)

Relais générique (event `interaction`, waiters du serveur) : le waiter survit à
une déconnexion du client (répondable après reconnexion) ; 120 s par défaut,
3 600 s pour Claude et Antigravity (la demande se ferme avec le turn),
`autoResolutionMs` respecté borné 1 s–10 min ; réponse tardive/double
ignorée ; fin/interruption de turn → interactions pendantes `declined` AVANT
le terminal ; les valeurs `secret` circulent uniquement dans le message WS
`interactionResponse` — jamais dans les événements, `answerSummary`, journal
ou logs.

| Source | Méthode native | Relais | Réponse au refus sûr |
|---|---|---|---|
| Claude Ask | `canUseTool` (SDK, bloquant) | **via le HARNAIS** : event `interaction` approval (meta + journal, attribué au turn), répondu par `interactionResponse` (durcissement post-025) | deny |
| Codex approvals | `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval`, `execCommandApproval`, `applyPatchApproval` | `interaction` approval (Allow once / Deny) sur les runs interactifs ; auto-réponse par sandbox (full uniquement) pour reviewer/quickAsk | decline/denied ; permissions vides + `strictAutoReview` |
| Codex user input | `item/tool/requestUserInput` (1-3 questions, options, `isOther`, `isSecret`) | `interaction` user_input (formulaire, Other, secret=password) | `{answers:{}}` |
| MCP elicitation | `mcpServer/elicitation/request` form / openai-form / url | `interaction` mcp_elicitation (champs du schéma form ; url → domaine + accepter/refuser, JAMAIS d'ouverture sans clic) | `{action:"decline"}` |
| Dynamic tool | `item/tool/call` | non relayé : réponse `unsupported` explicite (Atelier ne déclare aucun dynamic tool client) | `success:false` |

Réponse WS frontend : `{type:"interactionResponse", requestId, response}` avec
`response` = `{allow}` (approval), `{answers}` (user_input, valeurs secrètes
incluses ICI seulement), `{action, content?}` (elicitation).

Câblage des politiques : `buildThreadOptions` — un `sandbox` EXPLICITE
(reviewer read-only) prime et n'est jamais escaladé ; sinon `permissionMode`
résolu par `resolveCodexSafety` ; l'absence des deux = appelant programmatique
historique (full access explicite). `additionalDirectories` writable seulement
hors read-only. Mode Plan : `collaborationMode` complet (settings.model du
tour, sinon `collaborationMode/list` mis en cache ; introuvable → tour
read-only sans plan natif + diagnostic visible `__permission-fallback`).

### permissions d'un chat (2026-12-23)

- La carte dit ce que « Autoriser » couvre. Un clic peut valoir pour le chat :
  l'accord est gardé dans sa fiche (`permissionGrants`, par agent, et
  `"atelier"` pour les outils d'Atelier), se voit dans le menu du cadenas et s'y
  retire (`forgetPermission`). Jamais au-delà du chat.
- Les règles « ask » et « deny » de la personne, ses hooks et `safetyCheck`
  passent toujours avant un accord.
- `setPermissionMode` change le mode en pleine réponse chez Claude et
  Antigravity ; chez Codex, seul « Accès complet » vaut tout de suite.
  `permissionModeSet` dit ce qui vaut maintenant.
  `permissionModeAt` départage deux écrans, `permissionModeBeforePlan` est le
  mode retrouvé en quittant le plan.

### commandes « / » (2026-12-24)

- L'agent doit lire la commande telle qu'elle est tapée. `typed` est cette
  commande, à la fin de `prompt`, quand le message porte autre chose (fichier
  joint, sélection). Le serveur garde à part ce qu'il ajoute lui-même
  (`SlashMessage {typed, added}`).
- Claude reçoit deux blocs, l'ajout puis la commande. OpenCode reçoit l'ajout
  par un message silencieux de son serveur local (`noReply`), puis la commande
  seule.
- Un « / » qui n'est pas une commande de l'agent (un chemin) part précédé de
  `User message:` : OpenCode et Antigravity l'avaleraient sans un mot.
- `listCommands {provider, startAgent}` rend toutes les sources, sans retirer les
  doublons : l'écran filtre par agent, puis garde le premier de chaque nom.
  `startAgent` permet de lancer la CLI ; seule l'ouverture du menu le demande.
- `/clear` (`codexClear`, `ws_router/vider.rs`) ne part jamais comme message. Il
  refuse pendant une réponse, retire l'objectif, oublie la session, et la marque
  passe par le harnais. Après lui, comme après une compaction, l'agent reçoit de
  nouveau ses consignes.

### revenir avant un message, bifurquer (2026-12-24)

- `provider.session_until(session, &Cut)` arrête la session au même endroit que
  le chat : une copie, l'originale n'est jamais modifiée. `Ok(None)` = l'agent ne
  sait pas, l'historique repart en texte avec le message suivant ; `Err` = rien
  ne change.
- Le point exact vient des timbres `session: {at, read, unread}` des événements.
  Claude et Codex font leur copie avec le message suivant (`forkPending`,
  `forkAt`), OpenCode tout de suite.
- Un message gardé que l'agent n'a jamais lu lui est redonné avec le suivant.
- Réponse `reverted {setAsideTo}`, puis `historyChanged` à tous les écrans.

### OpenCode : son serveur local (2026-12-24)

`opencode acp --port N` sert aussi une API locale. Atelier y écoute ce que le
protocole ACP tait : état des outils, nouvel essai, refus du modèle. Jamais de
`--hostname`, jamais de mot de passe posé par Atelier. Sans cette API, le chat
marche, avec moins de détails. Une réponse vide est un échec, dit comme tel.

## Journal canonique

`~/Library/Application Support/atelier-studio/harness-history/<sha256(threadId)>.jsonl`
— dossier 0700, fichiers 0600, jamais servi par HTTP. Première ligne :
`{schemaVersion, threadId, date, provider}`. Append-only, une ligne JSON par
état durable, dernière ligne tronquée ignorée avec diagnostic. `materialize`
compacte les éphémères. Migration : seed `legacy-import` une seule fois au
premier send post-upgrade. `/clear` = frontière de session native dans le MÊME
chat. Fork = copie jusqu'au point de fork ; revert = tombstone logique
(`truncate_from`), jamais de réécriture destructive. La fiche s'écrit d'abord ; si
le journal refuse, elle est rétablie et rien ne change.

## Capabilities provider

```js
{ resume, steering, queue, goals, tools, toolOutput, permissions,
  interactiveInput, mcpElicitation, durableHistory }
```

Le sidecar (registry) est l'autorité des modèles/efforts/capabilities ;
`providerStatus()` les renvoie ; le frontend n'a JAMAIS de seconde liste d'ids.
`durableHistory:true` seulement après qu'un vrai tour du provider a passé le
test journal/reload. Providers API chat-only : `tools:false`.

### agent retiré, enlevé ou absent (2026-12-24)

- **Retiré** : `RETIRED` (`registry.rs`) et `RETIRED_AGENTS`
  (`src/lib/providers.ts`) listent les agents qu'Atelier ne lance plus (`grok`,
  `gemini`). Rien de leurs chats n'est supprimé : la fiche garde l'agent qu'elle
  porte, avec son icône, son nom et son historique.
- **Enlevé** : un fournisseur par API sorti des réglages compte comme retiré.
- **Absent** : un agent d'Atelier qui n'est pas installé ici garde ses chats ; il
  suffit de l'installer.
- Un message écrit dans le chat d'un agent retiré ou enlevé (nouveau, en file,
  « Modifier et renvoyer », correction d'une relecture) part à l'agent par
  défaut, dans une suite « ↪ titre » qui reçoit l'historique. La ligne au-dessus
  de la boîte le dit avant l'envoi.
- Côté serveur, `provider_absent(id)` (`agent_mcp.rs`) est la seule phrase d'un
  agent qu'on ne peut pas lancer, dans les trois cas.

## Maintenance

- `harness_events` est la seule porte d'émission durable ; une émission directe
  `{type:"event"}` depuis provider/router est un défaut de review (exception :
  événements globaux hors-turn documentés).
- MàJ `@openai/codex-sdk`/CLI : régénérer le schéma, comparer, ajuster fixtures.
- MàJ `@anthropic-ai/claude-agent-sdk` : rejouer fixtures tool_use/tool_result,
  permissions, compact, resume.
- Nouveau provider : déclare ses capabilities et produit ce contrat, ou annonce
  explicitement les dimensions indisponibles.
- Journaux = données locales sensibles ; export/sync/cloud = plan
  privacy/security séparé + consentement explicite.

# Pièges connus — éditeurs galerie (diff, versions, rewrap, commentaires)

Leçons tirées d'échecs non triviaux résolus. **Avant de toucher à
`gallery/assets/diff_versions.js`, `latex_studio.html` ou `code_editor.html`,
lire cette page** — puis lancer `node gallery/tests/unit/diff_suite.mjs`
(290 tests au 2026-09-14) qui verrouille tout ce qui suit. La suite est obligatoire au
protocole de relance dès que `gallery/` est touché.

Contexte : les éditeurs sont des pages web servies dans des **iframes WebView**
(WKWebView macOS) à l'intérieur de l'app Tauri. Plusieurs pièges viennent de là.

---

## 1. Le `localStorage` du WebView ne survit pas au redémarrage de l'app

Ce qui semblait être « je perds mes diffs au redémarrage » était en fait la
perte silencieuse du `localStorage` de l'iframe entre deux lancements.

**Règle** : toute donnée d'éditeur qui doit survivre au redémarrage se persiste
**côté serveur** (`GET/POST /versions` → `.fig_thumbs/dv_versions/<md5>.v3.json`,
§26). Le `localStorage` ne tient qu'un brouillon : ce que le serveur n'a pas
encore reçu, pour une page rechargée entre-temps. Jamais la source de vérité.

## 2. `if(dirty) return` dans le poll de rechargement externe DÉTRUIT le travail de l'agent

Ancien poll : « si le buffer a des modifs non sauvegardées, ignorer le disque ».
Conséquence : quand un agent écrivait le fichier pendant que tu tapais, ses
modifs étaient invisibles, et ton `⌘S` suivant les **écrasait** après un « disk
conflict ».

**Règle** : buffer propre **ou dirty cosmétique** (même contenu que
`lastSavedText` aux blancs près — typiquement après rewrap auto) → recharger ;
buffer *dirty* réel → **fusion trois-voies**
`Diff.applyPatch(buffer, structuredPatch(base, disque), {fuzzFactor:2})` où
`base = lastSavedText`. Conflit superposé (`applyPatch` renvoie `false`) : NE PAS
avancer `diskMtime` (la garde de `save()` reste armée), avertir, ne rien écraser
**mais versionner quand même** l'écriture agent (`diffPush(base, diskText)`) pour
que la timeline grossisse. Après rewrap post-reload, **refiger** `lastSavedText`
sinon le dirty cosmétique rebloque le passage agent suivant. Vaut pour les DEUX
éditeurs.

### 2b. « tout · N » sans HEAD n'affichait que le dernier delta

Fichier non suivi par git → pas de pseudo-version HEAD. L'idx par défaut tombait
sur `VERSIONS.length - 1` → le mode « tout » ne montrait que la dernière
intervention, alors que le compteur annonçait N. **Règle** : `baseIndex()` =
HEAD si présent, sinon **idx 0** (première snapshot de session) pour un vrai
cumul.

## 3. La base des diffs = dernier commit SIGNIFICATIF, jamais HEAD nu

Un hook Stop global auto-committe les fichiers suivis à chaque fin de tour
d'agent (`~/.claude/hooks/auto-commit-stop.sh`, message écrit par Haiku, préfixe
`auto:` OBLIGATOIRE). Si la gouttière/`±`/Message IA prenaient HEAD comme base,
elle se vidait quelques minutes après chaque sauvegarde.

**Règle** : `gitBase(root)` = premier commit dont le sujet ne matche pas
`/^auto: /`. Utilisé par `/githead`, `/commitmsg`, `/gitcommit`. Ne jamais
retirer le préfixe `auto:` du hook sans ajuster ce filtre.

### 3b. La base SUIT le dépôt — mais l'ancre du journal, jamais (2026-08-23)

Symptôme : « je committe et le diff reste ». Deux causes cumulées.

D'abord la base de session était **gelée** (`baseGitLocked`) : un commit
significatif en cours de session rafraîchissait `headText` (donc la gouttière)
mais ni le `±` cumulatif ni le compteur du ruban — il fallait rouvrir le
fichier. Désormais `fetchHead` compare le **sha** : nouveau sha = vrai commit
(le filtre `auto:` garantit qu'un tour d'agent n'en produit pas), donc
`baseVersion`/`baseTs` avancent et les interventions désormais committées
quittent le cumul « tout » et le ruban (elles restent dans l'historique).
Trois garde-fous :
- l'avancée est **retenue** pendant un voyage dans le temps (`tt` ou
  `navMode >= 0`) et réglée au retour à « tout » — renuméroter les
  interventions sous les yeux déplacerait la vue affichée (cf. §8) ;
- le texte de départ du journal (`journal.anchor`) ne bouge JAMAIS : posé une
  fois (`init`), ni l'éditeur ni le serveur ne le remplacent. C'est la base
  D'AFFICHAGE (`baseVersion`) qui avance ;
- une base explicite (`?base=…`, visionneuse de diff) n'est jamais rebasée.

Ensuite — et c'est ce qui bloquait vraiment — **un arbre propre ne veut pas
dire « rien à jalonner »**. Quand le hook Stop a déjà committé le travail en
`auto:`, `git commit -m … -- fichier` échoue alors que le fichier diffère
toujours de la base significative : `/gitcommit` doit retomber sur
`git commit --allow-empty -m …` pour poser le jalon. La route Node le faisait,
**la route Rust — celle que l'app exécute — non** : le bouton commit de
l'éditeur répondait « commit refusé : git commit ciblé a échoué » et la base
ne pouvait plus jamais avancer. Verrouillé côté Rust par
`gitcommit_places_a_milestone_when_auto_commits_left_a_clean_tree`
(`tests/http_smoke.rs`), côté Node par « gitcommit jalon sur arbre propre ».

**Leçon de parité** (historique) : jusqu'au 2026-09-14 l'étage A de
`diff_suite.mjs` interrogeait le serveur Node alors que l'app tournait sur
Rust — un test vert ne prouvait rien. Depuis, l'étage A spawne
`atelier-gallery-server` (Rust) via `gallery/tests/gallery_server.mjs` : la
suite exerce le même binaire que l'app. Deux pièges de ce serveur pour les
harnais : (1) un HTML arbitraire à la racine du projet est servi sous
`Content-Security-Policy: sandbox` → une page hôte de test doit passer par
`serveHostPage()` (page.route), sinon la galerie encadrée a une origine
opaque (« 0 files ») ; (2) le watcher fs doit rester actif (pas de
`--no-watch`) pour les specs de rechargement externe.

## 4. Basculer d'onglet interne (display:none) ne déclenche NI `visibilitychange` NI `IntersectionObserver`

Vérifié empiriquement dans le WebView : un iframe passant de `display:none` à
`block` ne reçoit aucun de ces deux signaux (l'IO reste à 0 même une fois
visible). `visibilitychange` ne concerne que le passage premier-plan de l'app
entière.

**Règle** : pour réagir à l'activation d'un onglet interne, c'est l'app qui
prévient l'iframe — `AtelierPane` poste `{type:"atelier-tab-activated"}` au
`contentWindow` de l'onglet actif (effet sur `activeTab`). Utilisé par le
forward-sync SyncTeX à l'ouverture de l'onglet PDF.

## 5. Le rewrap ne doit JAMAIS toucher un bloc contenant un `%`

Un rewrap qui fusionne mot à mot un bloc prose+commentaire fait atterrir le `%`
au milieu d'une ligne repliée → tout ce qui suit « fuit » comme commentaire puis
comme texte de document → `Missing \begin{document}` fatal, commentaires
éclatés, texte parasite dans le PDF.

**Règle** : `reflowable(block)` — un bloc 100 % commentaires est reformatable
(préfixe préservé) ; un bloc LaTeX contenant un `%` non échappé (`\%` neutralisé)
est INTOUCHABLE. Les lignes 100 % commande (`\documentclass`, `\begin{document}`,
`\section` seul) sont des frontières intangibles, jamais fusionnées dans la prose.
S'applique à `⌥Q`, `⇧⌥Q` et au rewrap auto de `⌘S`.

## 6. Les commentaires ancrés par position absolue meurent au `setValue`

`cm.setValue()` (rechargement agent, restauration de version) détruit **toutes**
les marques ; un `replaceRange` (rewrap) détruit celles à l'intérieur du bloc.
Ancrer par `{from,to}` fixes = commentaires perdus à chaque passage de Claude.

**Règle** : ré-ancrage **par contenu** (`texcFind`) — recherche exacte du passage
cité, puis normalisée aux blancs (survit aux retours à la ligne déplacés DANS le
passage), candidate la plus proche de l'ancienne position. Déclenché sur
`change` origin `setValue` (ré-ancrage complet) et sur frappe (sync depuis les
marques vivantes). Passage introuvable = orphelin gardé et retenté, jamais
supprimé en silence.

## 7. `⌥Q` produit « œ » sur clavier mac → les keymaps CodeMirror le ratent

Un raccourci Option+lettre est capté par la couche clavier avant CodeMirror.

**Règle** : brancher ces raccourcis sur `e.code` (touche physique, ex.
`KeyQ`/`ArrowDown`) au niveau `document`, pas via `cm.addKeyMap`. Idem `⌘A` que
le menu natif de l'app peut avaler avant l'éditeur.

## 8. Le sélecteur `±` ne doit jamais bouger sous les yeux de l'utilisateur

À chaque sauvegarde, `push()` déplaçait la sélection sur la version fraîchement
créée → diff minuscule/vide à chaque `⌘S`, et bascule de vue si la comparaison
était ouverte.

**Règle** : cible par défaut du `±` = la base (diff **cumulatif**, comme la
gouttière). Si la comparaison est ouverte, la sélection ne bouge JAMAIS ; les
`push` la rafraîchissent sur place. Les versions intermédiaires restent
accessibles via le panneau historique.

## 9. L'auto-commit balaie l'arbre avant un commit explicite

Le hook Stop peut committer tes changements de working-tree (`git add -u`) avant
que ton `git commit` manuel ne s'exécute → ton beau message se perd, le code
atterrit dans un `auto:`. Sans gravité (le code EST committé) mais surprenant.

**Règle** : après un commit qui « ne trouve rien à committer », vérifier
`git log` — le changement est probablement déjà dans le dernier `auto:`.

## 10. `setValue` plein document = ancre de souris projetée aux extrémités

Le rechargement agent remplaçait le document par UN changement `[0, length]`.
CM6 remappe toute position à travers chaque changement — y compris l'ancre du
**geste de souris en cours** (`basicMouseSelection.update` :
`start.pos = update.changes.mapPos(start.pos)`). Or `mapPos` projette toute
position intérieure d'un remplacement total vers une extrémité. Quand l'écriture
de l'agent tombait entre le `mousedown` et le `mouseup` d'un clic (fréquent :
l'agent stream plusieurs écritures pendant que l'utilisateur navigue), le clic
se terminait en sélection du point de clic jusqu'au début ou à la fin du
document — ou en défilement brutal vers cette extrémité. Sélections posées et
marques subissaient le même écrasement.

**Règle** : `setValue` ne remplace que la portion réellement modifiée (préfixe
et suffixe communs élagués, sans couper une paire UTF-16). Le remappage naturel
de CM6 fait alors le bon travail : ancre de souris, sélection, marques et
défilement hors zone restent exactement en place — ne PAS poser de sélection
explicite dans ce dispatch. Repli CM5 (`editor_factory.ts`) : remplacement
complet assumé, curseur replié à la tête.

**Vérification** : deux tests e2e (`rechargement agent…` dans
`editor_cm6.spec.js`), rejoués dans WebKit — moteur du WKWebView — via le
projet Playwright `webkit-selection`. Chromium seul ne suffit pas.

## 13. `style.display = ""` ne « remontre » pas un élément caché par une règle CSS

Le bouton Compiler de l'onglet PDF (2026-08-24) naissait `display:none` dans
`#compileBtn{}` puis se révélait par `compileBtn.style.display = ""`. Vider le
style inline ne fait que **rendre la main à la cascade** — la règle `none`
reprend, le bouton reste invisible. Relecture de code, contrat de suite et
`grep` étaient tous verts : seul le banc navigateur l'a vu (`locator resolved
to hidden`).

**Règle** : révéler un élément dont l'état caché vient d'une règle CSS se fait
par une valeur EXPLICITE (`inline-flex`, `block`…), jamais par `""`. Corollaire
plus général — un test de contrat qui grep le source peut **encoder le bug** ;
toute UI d'éditeur se déroule dans un vrai navigateur avant d'être déclarée
faite (même leçon que §12).

---

# Annexe sidecar (hors galerie)

## S1. Écrire dans le bundle .app à l'import d'un module sidecar = mort en boucle par TCC

Symptôme (diagnostic 018, résolu le 2026-07-09) : au premier lancement
post-build, app « Sidecar déconnecté » pour toujours ; les sidecars vivent
~4 s puis meurent, jamais de `sidecar.pid` ni de `sidecar.lock`.

Cause : `terminal.mjs` réparait le bit exécutable du `spawn-helper` node-pty
par un `chmodSync` **au chargement du module** — donc à l'intérieur du bundle
`.app` en prod. macOS 26 déclenche alors une consultation TCC « App
Management » (modification du contenu d'une app) qui **bloque l'appel sync
plusieurs secondes**, au-delà du budget startup Rust (4 s,
`read_startup_line`) → child tué → respawn → nouvelle consultation → boucle.
L'app étant signée adhoc, chaque rebuild = nouvelle identité TCC : le piège
frappe à CHAQUE premier lancement post-build.

Ce qui a rendu le diagnostic difficile : le blocage est **invisible hors
contexte app** — `node index.mjs` lancé d'un terminal démarre en ~1 s, quels
que soient cwd et env. Seul un process du bundle lancé par l'app est soumis à
la consultation. Preuve obtenue par `sample <pid>` du sidecar gelé
(`node::fs::Chmod` bloqué sur le main thread) puis hot-patch du bundle →
convergence immédiate.

**Règles** :
- jamais de `chmodSync`/`writeFileSync`/`mkdirSync` vers l'intérieur du
  bundle au chargement d'un module sidecar ; les bits/fichiers se posent au
  build (`stage-sidecar.sh`) ;
- si une réparation runtime est vraiment nécessaire : vérifier d'abord en
  lecture seule (`accessSync(p, X_OK)`) et n'écrire que si ça manque
  (cas dev, hors bundle → pas de TCC) ;
- tout fs synchrone au chargement ou dans un handler doit être court et
  local : un appel bloqué gèle l'event loop ET le health → le sidecar passe
  pour mort et se fait remplacer ;
- valider un changement sidecar **avec l'app buildée** (protocole de
  relance), pas seulement en lançant `index.mjs` à la main.

## S2. Un message « nu » (sans permissionMode) rétrograde le thread Codex en read-only pour toute la session

Symptôme (diagnostic du 2026-07-10) : le composer affiche « Full access »,
mais l'agent Codex répond « cette session est en lecture seule … je ne peux
pas demander d'autorisation d'écriture ». Le rollout codex montre le tour 1
en `danger-full-access` puis tous les suivants en `read-only`.

Cause : certains envois du frontend sont « nus » — sans `model`, `effort` ni
`permissionMode` : renvoi après rewind/édition (`reverted`, App.tsx),
renvoi de secours après erreur, tour de correction auto-review. Côté sidecar,
`resolveCodexSafety(undefined)` tombe (volontairement, plan 025) sur le repli
sûr `read-only/on-request` (+ `__permission-fallback` dans le ledger), et le
`thread/resume` ré-applique ce sandbox à TOUT le thread app-server ; comme
`turn/start` ne porte pas de sandbox, la démotion colle aux tours suivants.
Même piège via `goalRequest`/`compactThread`, qui reprennent un thread pas
encore chargé avec `sandbox: "read-only"` explicite (goal ACTIVE + app-server
relancé = démotion silencieuse).

**Règles** :
- le router mémorise la dernière sélection composer par thread
  (`lastTurn` dans le store) et les envois nus la réutilisent —
  `startProviderTurn` (router.mjs) ; model/effort ne se reprennent que sous
  le MÊME provider (jamais un id Claude chez Codex après handoff) ;
- `goalRequest`/`compactThread` reprennent avec le `permissionMode` réel du
  thread quand il est connu ; `read-only` reste le défaut sûr sinon ;
- tout NOUVEAU chemin d'envoi frontend doit porter la sélection complète, ou
  assumer explicitement le repli ; le marqueur `__permission-fallback` dans
  le ledger signale qu'un tour est parti sans mode connu ;
- diagnostic rapide : `grep __permission-fallback` dans le ledger du projet
  (`~/Library/Application Support/atelier-studio/ledger/`), et
  `turn_context.sandbox_policy` dans le rollout `~/.codex/sessions/…`.

## S3. La passerelle iPhone fige son amont à sa naissance — un sidecar remplacé la laisse sur un port mort

Symptôme (2026-09-11) : l'iPhone affiche « Atelier est déconnecté » (ou ne
charge rien) alors que `/remote/health` répond 200 — même via l'URL exacte du
téléphone (`https://<machine>.<tailnet>.ts.net:8443`, relayée par Tailscale
serve) — et que l'appareil reste récent dans `remote/devices.json`. Le chat
macOS, lui, fonctionne normalement.

Cause : `atelier-remote-gateway` reçoit son amont à la naissance
(`ATELIER_SIDECAR_BASE=http://127.0.0.1:<port>`, posé par
`remote_gateway::ensure()`) et ne le relit jamais. Si le sidecar a été
remplacé (nouveau port, nouveau jeton) sans que la passerelle le soit, toutes
les routes proxifiées (`/remote/v1/*`) partent vers un port mort → 502
`offline` « Atelier est déconnecté ». Deux leurres : `/remote/health` ne
teste que la passerelle (jamais l'amont), et l'auth d'un appareil met à jour
`lastSeenAt` avant que le proxy échoue — « appareil récent » ≠ « chat
joignable ».

Diagnostic (30 s) :

```bash
APP="$HOME/Library/Application Support/atelier-studio"
cat "$APP/remote/gateway.lock"                     # pid, bind, sidecarPort, sidecarTokenHash
python3 -c "import json;print(json.load(open('$APP/sidecar.lock'))['port'])"
lsof -nP -iTCP:18765 -sTCP:LISTEN                  # pid attendu = celui du verrou
tail -3 "$APP/remote/gateway.log"                  # ligne « … listening addr=… »
```

`sidecarPort` du verrou ≠ port courant de `sidecar.lock` ⇒ passerelle
périmée.

Réparation : relancer l'app (protocole de relance) ; au boot `ensure()`
compare `gateway.lock` au sidecar courant, tue l'ancienne passerelle et en
relance une. Le sidecar survit (réadopté via `sidecar.lock`) et l'appairage
iPhone aussi (le store est `remote/devices.json`, pas le process).

**Règles** :
- après toute relance d'app ou tout respawn de sidecar, recouper
  `sidecarPort` de `gateway.lock` avec le port de `sidecar.lock` : c'est
  l'identité de session de la passerelle ;
- les erreurs de ce chemin (`[atelier] gateway iPhone non disponible: …`)
  sortent sur le stderr de l'app, donc vers /dev/null quand elle est lancée
  par `open` : relancer avec `open -n --stderr /tmp/atelier-app.log "$APP"`
  pour les lire ;
- un `RUST_LOG=warn` dans l'environnement du lanceur prive `gateway.log` de
  sa ligne `listening` — absence de log ≠ absence de démarrage ;
- vérifier la chaîne sans iPhone : `pair` puis `revoke <id>` via
  `remote/pair.sock`, et `GET /remote/v1/threads` sur l'URL Tailscale (200
  attendu, quelques centaines de fils) ;
- cas encore inexpliqué (2026-09-11) : deux boots (21:57, 22:56) n'ont pas
  remplacé une passerelle périmée, faute de trace conservée. Si ça se
  reproduit, capturer le stderr comme ci-dessus avant de conclure.

## 12. cm6 rend le diff NATIVEMENT — la boucle de marques d'applyRender est du code mort sous cm6

Symptôme (2026-08-17) : fonctionnalité branchée sur les marques du diff
(publication vers la vue Lecture) parfaitement câblée, testée par lecture de
code, bundles vérifiés à l'octet — et rien à l'écran, alors que l'éditeur
affiche de belles marques.

Cause : sous le moteur cm6, `render()` fait `cm.showMergeDiff(...)` puis
`return` AVANT la boucle dAddM/dDelW. Tout ce qui est accroché à cette boucle
(publication `onMarks`, widgets, compteurs) ne tourne que sous l'ancien moteur.
Les marques visibles viennent de l'extension merge native, pas de la boucle.

**Règles** :
- Toute consommation des changements du diff passe par `computeSrcMarks()`
  (sémantique de la boucle sans CodeMirror) + `publishMarks()`, alimentés par
  la distribution async qui tourne DANS LES DEUX chemins (flag `nativeShown`).
- Avant d'accrocher quoi que ce soit à applyRender, vérifier quel moteur
  exécute quoi : `grep hasNativeMergeDiff`.
- Vérifier une feature d'éditeur = la DÉROULER dans le navigateur (serveur
  galerie jetable sur un dépôt git de scratch + `__dv.push` pour fabriquer une
  intervention), pas seulement relire le code : ici trois « fix » plausibles
  ont été livrés avant que l'instrumentation ne montre le vrai chemin.
- Le serveur galerie sert `.fig_thumbs` depuis un cache provisionné AU BOOT et
  le navigateur cache par origine : instrumenter = redémarrer le serveur ET
  changer de port.

## 14. Extraire un bloc CSS vers un chunk lazy exige de greper tous les consommateurs non-lazy

Symptôme (revue finale lot 2, 2026-08-28) : le bloc `.settings-page.narrow`,
`.set-nav-compact`, `.set-headline-actions`, `.set-notice` (focus-visible
compris) déplacé d'`App.css` vers `src/styles/settings-sheet.css`, chargé
seulement quand `SettingsSheet` (lazy) est monté — sélecteurs vérifiés
uniques dans `App.css` avant le déplacement, aucune règle écrasée plus bas.
Et pourtant `SetBench.tsx` (banc de captures de la page Réglages, monté hors
`SettingsSheet`) régressait sur le golden `settings-setup-1280-dark` :
`.set-headline-actions` retombait à `display:inline`.

Cause : vérifier l'unicité des sélecteurs dans `App.css` ne dit rien sur QUI
importe ces règles. `SetBench` rend `SettingsPage` directement et n'importait
que `tokens.css`/`primitives.css`/`App.css` — jamais le chunk lazy, donc
jamais le CSS extrait.

**Règles** :
- Avant tout déplacement de bloc CSS vers un chunk lazy, `grep -rl` le nom du
  composant stylé (ici `SettingsPage`) pour lister TOUS ses points de montage,
  bancs de test compris — pas seulement chercher où les sélecteurs
  apparaissent dans le CSS.
- Un banc n'a pas de budget de boot à préserver : il peut importer le chunk
  extrait directement en tête de fichier, sans lazy-loading.
- Faire tourner les goldens visuels concernés (`npx playwright test -c
  tests/visual -g "<nom>"`) après tout déplacement de CSS, même quand le
  diff semble purement organisationnel.

## 15. Sélection CM6 = sélection NATIVE ; tout ce qui recalcule par tick de drag se paie en saccades

Symptôme (2026-09-06) : sélection à la souris et frappe « pas parfaitement
fluides » dans l'éditeur LaTeX (moteur cm6, wrap actif), surtout sur un
document long. Banc `gallery/scripts/bench_editor.mjs` (WebKit, moteur du
WKWebView) : 10,8 ms par pas de drag, 15,8 ms par caractère frappé.

Causes, toutes dans le code Atelier, aucune dans CM6 lui-même :
- La sélection visible était une `Decoration.mark` (`cm-clsel`) recalculée à
  CHAQUE transaction de sélection, pendant que la couche `drawSelection` de
  CM6 et la `::selection` native étaient rendues transparentes à coups de
  `!important`. Une mark redécoupe les spans de chaque ligne touchée, par-dessus
  les spans de coloration — c'est le cas le plus cher des trois.
- `ghost_ai.mjs` dispatchait `setGhost(null)` à chaque mouvement de curseur,
  même sans changement : deux cycles de vue par tick. Et `tokens()` retokenisait
  le document entier à chaque frappe.
- `highlightSelectionMatches` officiel rescanne le viewport à chaque tick, sans
  temporisation.
- `hangingIndent` posait des styles inline par ligne sur `geometryChanged`, que
  le wrap déclenche lui-même → reflow en boucle.
- La pile CM5 entière (CSS + addons) restait chargée dans la page alors que
  seul cm6 s'instancie : d'où la guerre de `!important`.

**Règles** :
- La sélection visible est la sélection native du navigateur, stylée par
  `::selection` dans le thème (`SELECTION_RENDERING` dans
  `cm6/studio_editor.mjs`). Ni `drawSelection()`, ni mark par transaction.
  Verrouillé par `studio_editor_contract.test.mjs`.
- Rien de coûteux sur `selectionSet` : ce qui doit suivre la sélection (bridge
  `/selinfo`, surlignage des occurrences, synctex) attend le REPOS (≥ 150 ms).
- Dans un `updateListener`, ne dispatcher que si l'état visible change vraiment
  (comparer avant/après) — un dispatch « vide » est un cycle de vue complet.
- Toute scan plein document (`doc.toString()` + regex) se mémoïse par instance
  de `state.doc` (Text immuable) ou par fenêtre de fraîcheur.
- Un `ViewPlugin` qui pose des styles inline ne réagit jamais à
  `geometryChanged` nu : comparer la mesure qui l'intéresse (chasse, hauteur).
- Après toute modification du chemin sélection/frappe : `node
  gallery/scripts/bench_editor.mts` avant/après (référence post-correctif :
  ≈ 2 ms/pas de drag, ≈ 3,7 ms/caractère en WebKit).
- La couleur de sélection passe par UNE règle universelle
  `::selection{background:var(--cm-selection,Highlight)}` et la variable
  `--cm-selection` (thème, `.cm-editor .cm-content`). Un `::selection` limité
  à l'éditeur (`.cm-content ::selection`, `.cm-line::selection`, ou celui des
  thèmes @uiw, retiré par `settings: {selection: ""}`) triplait le recalcul
  des styles de chaque ligne entrant à l'écran pendant le défilement (banc
  Chromium du 2026-09-29 : tâches longues 1,3 s → 0,3 s sur 150 crans).

## 16. `@overleaf/lezer-latex` : ESM sans extensions — importable seulement à travers esbuild

Symptôme (2026-09-06) : après le passage de `.tex` au parseur LR d'Overleaf,
`studio_editor_contract.test.mjs` cassait au chargement : Node ne résout pas
`import "./latex"` (sans `.js`) dans `node_modules/@overleaf/lezer-latex/dist/`.
Tout module qui importe `studio_editor.mjs` directement sous Node meurt de la
même façon ; les bundles, eux, passent (esbuild résout sans extension).

**Règles** :
- Les helpers purs dont les tests Node ont besoin (`languageKindFor`,
  `countColumn`…) vivent dans `cm6/studio_compat.mjs`, sans dépendance
  lourde ; `studio_editor.mjs` les réexporte. Les tests importent le compat.
- Pour sonder le parseur côté Node (types de nœuds, arbre d'un extrait) :
  fichier temporaire DANS `gallery/assets/cm6/latex_lang/` (résolution
  `node_modules` de la galerie), `npx esbuild … --bundle --platform=node`,
  puis exécuter le bundle. Ne pas laisser le fichier temporaire.
- Le paquet est sous AGPL-3.0 (grammaire de production d'Overleaf). Le câblage
  CM6 (styleTags, pliage, plan, diagnostics) est à nous, dans
  `latex_lang/index.mjs` ; `.bib` reste sur le mode flux `stex`.
- Les alertes de structure ne viennent PLUS des nœuds d'erreur de l'arbre
  (2026-12-23). `syntaxTree(state)` est partiel : 20 ms par changement, puis un
  travail de fond qui s'arrête 100 000 caractères après l'écran. À la coupe, le
  parseur referme de force tout ce qui est ouvert : `\begin{document}` passait
  pour un environnement oublié dès l'ouverture d'une thèse d'un seul fichier. Et
  même complet, l'arbre accuse le début du document pour une accolade de trop au
  chapitre 5. `latex_lang/structure.ts` lit donc le texte entier (877 Ko en une
  dizaine de millisecondes) et souligne l'accolade ou l'environnement fautif.
  Avant de toucher à ses règles, les rejouer sur de vrais documents : paquets
  Ubuntu `texlive-publishers`, `texlive-science`, `texlive-humanities` (774
  fichiers, 3 alertes, toutes justes) et le guide de KOMA-Script (89, aucune).
- Ces alertes restent des AVERTISSEMENTS ; les erreurs de compilation
  (`! … l.N`) sont les seules « erreurs », posées via `cm.setDiagnostics` dans
  un champ dédié que le linter relit (sinon la première frappe les effaçait).

## 17. Recharger ou reconfigurer l'éditeur pendant une sélection : la hauteur réestimée perd la position, l'ancre de texte la garde

Symptôme (2026-09-11) : après une écriture d'agent sur le `.tex`, un clic-glisser
court se terminait en sélection de la ligne 480 jusqu'à la fin du document, et la
vue partait en tête (mesuré : `scrollTop` 5850 → 19). Rien ne se produisait tant
que le fichier n'était pas modifié à l'extérieur.

Cause : deux mécanismes distincts, à ne pas confondre.
1. L'ouverture AUTOMATIQUE de la vue Diff (écriture externe) passait par
   `gotoChange(…, true)`, donc `scrollIntoView` sur le premier bloc modifié —
   ici la ligne 20, c'est-à-dire la tête. La revue doit s'ouvrir SANS naviguer ;
   `gotoChange` reste réservé à l'ouverture demandée par l'utilisateur (`Diff`,
   `‹ n/N ›`).
2. CM6 RÉESTIME la hauteur du document quand on remplace le buffer ou qu'on
   reconfigure la vue (chunks repliés/insérés). Mesuré sur un `.tex` de 700
   lignes : `scrollHeight` 7709 px → 4069 px, soit un plafond de `scrollTop` à
   3395 px. Une position profonde en pixels ne désigne alors plus la même ligne,
   et toute restauration par `scrollTop` est BORNÉE — même rejouée plus tard
   (5850 → 3430).

**Règles** :
- Restaurer une ANCRE DE TEXTE, pas des pixels. Depuis le 2026-12-23 c'est
  `place.hold(…)` (`cm6/held_place.ts`, piège n°29) qui le fait, sans attendre
  deux images : `scrollSnapshot` et `reconfigurePreservingViewport` ont disparu.
- Différer TOUTE reconfiguration tant qu'un geste de sélection est en cours
  (`pointerdown` → `pointerup`, plus `pointercancel`) : remplacer le buffer ET
  ouvrir la vue Diff reconstruisent le DOM sous le pointeur, ce qui détache
  l'ancre native du glisser et fait terminer la sélection à une extrémité.
  `deferWhileSelecting` met le travail en file et l'exécute au relâchement ; le
  buffer passe AVANT la revue, qui doit comparer le texte à jour.
- Un test qui verrouille la position interroge l'ancre via
  `cm.getViewportAnchor()` ou la hauteur d'une rangée à l'écran
  (`cm.charCoords`), jamais `getScrollInfo().top` : dans cet éditeur le pixel
  défilé n'est pas stable, la ligne l'est.

**Vérification** : `editor_cm6_scroll.spec.js` (rechargement pendant un glisser,
écriture pendant que la revue est ouverte, fusion distante) en WebKit **et**
Chromium ; `rechargement agent…` et `latex individual review automatically
opens…` (`editor_cm6.spec.js`) verrouillent l'ouverture automatique sans
recentrage. Suite galerie complète : 101 passés, et les 5 échecs restants
(`diff.spec.js` 434 / 800 / 830, `core.spec.js` 808) échouent à l'identique
avant le correctif — recoupé sur `HEAD~1`.

## 18. Un clic reste un clic : pas de sélection au tremblement, pas de glisser natif d'une sélection

Symptôme (2026-09-30) : dans l'éditeur LaTeX, en cliquant un peu partout, un
clic sélectionnait souvent tout un bloc et la vue défilait toute seule.

Deux gestes de CodeMirror 6, sans rien d'Atelier dessous :
1. `MouseSelection` étend la sélection au premier `mousemove` de l'appui,
   SANS seuil de distance. Une souris qui bouge d'un pixel en cliquant, au
   ras de la limite entre deux rangées, sélectionne une rangée entière (et,
   en texte fluide, plusieurs lignes source jointes). Banc Chromium, 120 clics
   au hasard : 10 sélections parasites à 1 px de tremblement, 17 à 3 px.
2. Un clic DANS la sélection existante : CM6 laisse le `mousedown` au
   navigateur (`dragging = null`) pour permettre le glisser-déposer du texte.
   Dès quelques pixels de mouvement, le navigateur lance un glisser natif : la
   sélection reste en place, la vue défile quand le pointeur approche d'un
   bord, et le dépôt DÉPLACE le texte sélectionné.

**Règles** (`cm6/click_gesture.ts`, branché dans `studio_editor.ts`) :
- `mouseSelectionStyle` : un appui qui bouge de moins de `CLICK_SLOP` (4 px)
  reste un curseur au point d'appui ; au-delà, sélection normale depuis ce point.
  Shift, ⌘, ⌥, Ctrl et les doubles/triples clics gardent le comportement de CM6.
- `mousedown` avant celui de CM6 : un clic simple dans la sélection la replie
  d'abord au point du clic, CM6 prend alors le geste en charge lui-même. Plus
  de glisser-déposer du texte dans l'éditeur (assumé : un dépôt accidentel
  déplaçait du texte de la thèse) ; `dragstart` sur le contenu est bloqué en
  filet.

**Vérification** : deux tests de `editor_cm6_scroll.spec.ts` (clic qui
tremble au travers d'une limite de rangées, clic dans la sélection avec 6 px
de mouvement), rouges avant le correctif, rejoués en WebKit par le projet
`webkit-scroll`.

## 19. Deux vues du même fichier partagent le `localStorage` : une sauvegarde avant le premier restore était effacée

**Symptôme** : deux pages LaTeX ouvertes sur le même fichier, ⌘S dans chacune ;
le serveur ne garde qu'une intervention (CI, run 233), ou la révision diffère
de celle attendue.

**Cause** : `restoreVersions` part du journal `texDiffV1:<path>` du
`localStorage`, **commun à toutes les vues de l'origine**. Une vue qui pousse
une intervention avant la fin de son premier restore la voyait remplacée par
le journal de l'autre vue (`replaceWithV2`), puis n'envoyait plus qu'un
`set-current`. Côté serveur, `POST /versions` faisait lecture, contrôle de
révision et écriture sans verrou : deux POST à la même révision pouvaient être
acquittés tous les deux, le second écrasant le premier.

**Règles** : chaque page a son brouillon (`texDiffV1:<path>#<page>`). À
l'ouverture, elle reprend ceux qu'elle trouve pour ce fichier (`takeDrafts`),
puis n'y regarde plus : un brouillon commun, relu en cours de route, faisait
envoyer à chaque vue ouverte le travail de l'autre (un 409 et une révision de
trop, 2026-12-23). Les pas du serveur et les siens se rangent par date, sans
doublon, car un pas porte son identifiant ; un 409 rend l'état du serveur, elle
y remet ce qu'il n'a pas et repart ; le serveur prend un verrou de fichier
(flock) autour de lecture + contrôle + écriture. Une révision « en trop » n'est
pas une perte : la baseline (`init`) d'une vue compte une révision. Vérifier
`count` et `distinctIds`, et la révision exacte seulement après avoir attendu
cette baseline.

**Vérification** : B16b à B16d, B17b et « 409 sans fin » dans `diff_suite.mts` ;
`des_post_versions_concurrents_ne_perdent_aucune_intervention` dans
`rust/crates/atelier-gallery/tests/http_smoke.rs` ; les deux tests « two open
pages » de `diff.spec.ts`. Historique : [TESTS_INSTABLES.md](TESTS_INSTABLES.md).

## 20. L'id d'un groupe matplotlib ne désigne rien d'une version à l'autre de la figure

matplotlib numérote ses groupes par sorte sur TOUTE la figure (`text_21`,
`line2d_18`) : une graduation de plus et `text_21` n'est plus le titre. Remettre
une retouche par son id la pose donc sur un autre élément, en silence.

- **Retrouver par la nature** (`gallery/src/browser/svg_layer.ts`) : le libellé
  dans le même bloc ; sans libellé, ou s'il se répète, la place exacte (« 2e
  courbe sur 3 »). Rien de sûr : la retouche reste dans le calque avec
  `lost: true`, l'éditeur le dit, et la version suivante de la figure la
  réessaie.
- **Le libellé est en commentaire DANS le groupe** (`<g id="text_21"><!-- Année -->`)
  dès que le texte est dessiné en glyphes, le réglage par défaut. `textContent`
  est alors vide.
- **Les glyphes et les symboles de `<defs>` servent à toute la figure** : colorer
  le `<path>` d'une lettre la recolore dans les autres textes. La couleur d'un
  texte se pose sur le `<g>` qui suit son commentaire.
- `/save-svg` refuse (409) une figure refaite depuis sa lecture : ne pas
  contourner, l'éditeur la relit et y remet les retouches.

Verrouillé par `gallery/tests/unit/svg_layer.test.mts` et
`gallery/tests/e2e/svg_retouches.spec.ts`.

## 21. Un double-clic se juge à l'heure et à la place des clics

Dans l'éditeur SVG, la figure capture le pointeur : le `dblclick` du navigateur
va à `<svg>`, jamais au libellé. On le compte donc à la main (`press`, dans
`svg_viewer_2.ts`).

- **À l'heure du clic** : `event.timeStamp`, jamais `Date.now()` dans
  l'écouteur. Page occupée 600 ms : deux clics séparés de 61 ms y arrivent à
  608 ms d'écart, et le champ ne s'ouvrait pas.
- **À la place du clic** : au deuxième, ce qui est sous le pointeur n'est plus
  le libellé (poignées, barre d'édition, en-tête qui s'agrandit).
- **Une main tremble** : jusqu'à 4 px, l'appui reste un clic. Sans ce seuil, un
  simple clic déplaçait l'élément d'un cheveu, sans rien dire.
- Dans un essai, `page.clock.install()` remplace aussi `event.timeStamp` : une
  page occupée s'essaie sans lui.

Verrouillé par `gallery/tests/e2e/svg_retouches.spec.ts`.

## 22. Un fichier qu'un agent écrit aussi ne s'enregistre pas d'un simple `write`

LaTeX, Markdown, code, figure ou cahier : un agent peut écrire le fichier dans
les millisecondes où Atelier l'enregistre. Sa version était effacée sans un mot
(mesuré : 84 fois sur 198 pour un petit cahier, 94 pour un gros).

- **Écrire** par `replace_durable` (`atelier-store`) ou `atomic_replace_text`
  (`atelier-core`) : ils revérifient le fichier juste avant de prendre sa place,
  et rendent la date de NOTRE version. Ne jamais la relire sur le disque après
  coup : ce serait parfois celle de l'agent.
- **Lire** la date d'abord, le texte ensuite.
- **Un texte tapé** part avec celui d'où l'on est parti (`base`, dans
  `NotebookTab.tsx`). Sinon, refermer une cellule que l'agent vient de changer
  remettait l'ancien code par-dessus le sien.
- Un essai fait écrire l'agent pendant la lecture ou l'écriture d'Atelier, pas
  après un délai fixe : avec un délai, il passe aussi sur le code fautif.

Verrouillé par `rust/crates/atelier-notebook/tests/cahier_ecrit_par_un_agent.rs`
et `src/components/NotebookTab.test.tsx`.

## 23. Réécrire le texte d'un bouton pendant l'appui fait perdre le clic à WebKit

Quand le texte sous le pointeur est remplacé entre l'appui et le relâché, WebKit
n'envoie pas de `click`, même si le nouveau texte est identique. Chromium
l'envoie. Le pied du Word se remet à jour à chaque réponse du serveur et à
chaque mise à l'échelle : 13 clics sur 60 y étaient perdus.

- Un bouton que la page remet à jour toute seule ne réécrit son texte que s'il
  change : `say(id, texte)` dans `docx_studio.ts`. React le fait déjà.
- Refaire le bouton lui-même (`innerHTML` de son parent) perd le clic dans les
  deux moteurs. Le panneau Versions garde le sien (`endHtml`) et ses rangées.
- Un essai appuie (`mouse.down`), fait changer la page, puis relâche. Il se joue
  dans WebKit (`webkit-docx`) : dans Chromium, il passe aussi sur un texte réécrit.

Verrouillé par `gallery/tests/e2e/docx_studio.spec.ts` et
`gallery/tests/unit/docx_versions.test.mts`.

## 24. WebKit peut traiter la réponse du serveur au milieu d'une mise en page

Quand une réponse arrive juste avant une image où rien d'autre n'attend, la suite
d'un `await fetch` peut tourner entre deux annonces de `ResizeObserver`. Ce
qu'elle change alors dans la page est annoncé une image trop tard, et WebKit
lance « ResizeObserver loop completed with undelivered notifications. » Mesuré
dans WebKitGTK 2.52.6 : 3 réponses sur 18 768. Dans le Word, c'était le pied, qui
passe de « Enregistrement… » à « Enregistré ».

- Une réponse qui change la page se traite dans une tâche neuve : `freshTask()`,
  dans `api()` de `docx_studio.ts`. Pas `setTimeout`, qui attend une seconde quand
  le panneau est caché, ni `requestAnimationFrame`, qui n'y tourne pas.
- Le lecteur PDF fait de même : toute réponse s'y lit par `pdfLife.json()`, jamais
  par `r.json()`. Une fiche s'y ferme quand sa note est enregistrée.
- Un `ResizeObserver` qui change la taille de ce qu'il regarde, ou de ce qu'il y a
  dedans, lance le même message à coup sûr. La boîte de note recalculait à
  l'ouverture une hauteur déjà juste ; elle ne la refait que si la largeur change.
- Le message ne nomme personne. Les essais disent quel élément a changé, et ses
  deux tailles (`nameLateSizes`, dans `gallery/tests/e2e/late_sizes.ts`).

Verrouillé par `docx_studio.spec.ts` et `pdf_coding.spec.ts` (`gallery/tests/e2e`),
qui rendent chaque réponse à ce moment précis (`replyMidLayout`), dans les deux
moteurs, et par `gallery/tests/unit/pdf_runtime.test.mts`.

## 25. Le clavier, la sélection et les accents ne suivent pas les mêmes règles dans WebKit

Relevé dans WebKitGTK 2.52.6 avec de vraies touches, pour le Word (PR #307).

- **Poser une sélection dans la page lui donne le clavier**, dans les deux moteurs.
  La réponse du serveur, ou une retouche d'un agent, ne le reprend donc jamais à un
  menu ou à un champ ouvert : `holder()` et `yieldTo()` dans `docx_studio.ts`.
- **WebKit efface la sélection de la page quand un champ, ou une rangée d'un menu
  ouvert au clavier, prend le clavier.** Ce qui la lit ou la peint après coup passe
  par la dernière place connue (`heldSel()`). Pour y revenir : placer la sélection
  d'abord, `focus()` ensuite (`backToText()`). `focus()` seul met le curseur au début.
- **Un accent en deux temps (^ puis e) est une composition.** Avant d'écrire « ê »,
  WebKit retire le « ^ », et avec lui un paragraphe qui n'avait rien d'autre : la
  lettre allait au début du suivant. Un blanc sans largeur l'y retient le temps de
  la composition. Redessiner le paragraphe pendant ce temps la casse.
- **⇧Tab arrive sans nom sous Linux** (`key` vaut `Unidentified`, `code` vaut `Tab`).
  `AtelierStudioRuntime.bootstrap` le nomme pour toutes les pages de la galerie.
- **Un survol redessiné perd sa sortie** : si l'élément sous le pointeur vient d'être
  refait et que le pointeur s'en va dans les 150 ms, ni `pointerout` ni `pointerleave`
  ne partent. Suivre `pointerover` sur tout le document.
- **Un clic sur un `::before` ou un `::after`** met le curseur au début du paragraphe :
  leur donner `pointer-events:none`.

Verrouillé, pour le clavier et les accents, par `gallery/tests/e2e/docx_attente.spec.ts`
et `docx_barre.spec.ts`, dans les deux moteurs ; pour ⇧Tab, par
`gallery/tests/unit/studio_runtime.test.mts`.

## 26. À la 96e sauvegarde d'un chapitre, l'historique refusait tout, en silence (2026-12-23)

**Symptôme** : sur un gros `.tex`, l'historique et les décisions de la revue
s'arrêtaient un jour, sans message ; et chaque ⌘S gelait un peu plus longtemps
(540 ms à la fin). Neuf sauvegardes suffisaient pour une thèse d'un seul fichier.

**Cause** : le journal gardait chaque version en entier. À 8 Mio le serveur
refusait l'écriture, donc toutes les suivantes, et l'éditeur se taisait ; en
attendant, il récrivait tout le journal à chaque ⌘S, ici et dans le navigateur.

**Règles**
- Le journal est dans `rust/crates/atelier-store/src/versions_journal.rs`
  (format v3) : les textes y sont coupés en morceaux partagés, une sauvegarde ne
  coûte que ses paragraphes changés. S'il devient lourd (4 Mio), il **replie**
  les vieilles séances de l'auteur, puis laisse partir les pas les plus anciens,
  les passages encore à décider en dernier. Il ne refuse jamais une sauvegarde
  pour ça.
- Côté éditeur, `gallery/src/studio/core/version_journal.ts` (pur) dit ce qui
  reste à envoyer ; `diff_versions.ts` envoie, réessaie (5 s, puis jusqu'à
  60 s) et le dit au deuxième échec. Un élément refusé pour de bon est mis de
  côté et annoncé, les suivants passent : aucun arrêt définitif.
- Toute opération se rejoue sans effet. 409 : une autre vue a écrit, l'état est
  dans la réponse. 422 : le serveur n'a plus ces textes, on les renvoie. 400 :
  demande mal formée, rien n'est écrit.
- Les pas et les décisions rendent leur texte à la demande (accesseurs) : ne
  jamais les étaler (`{...pas}`), ce serait relire tout le document.
- Le dernier texte connu (`current`) est celui du **disque** (`getSaved`), pas
  celui de l'éditeur : un brouillon remis à l'ouverture, ou une fusion pas encore
  enregistrée, passerait sinon pour une écriture de l'agent.
- L'ancien fichier `<md5>.json` (v1, v2) est lu puis laissé intact : une version
  d'avant de l'app le lit encore, et ce qu'elle y ajoute revient au journal.

**Vérification** : les essais de `versions_journal.rs` ; `version_journal.test.mts` ;
l'étage A de `diff_suite.mts` (le vrai journal contre le vrai serveur,
130 enregistrements d'un chapitre de 80 Ko) ; « a version the server cannot
keep » dans `diff.spec.ts`. Le serveur en mémoire des essais
(`versions_server.mts`) est comparé au vrai, réponse par réponse.

## 27. Enregistrer, sonder, montrer une vieille version : trois gestes qui se croisent (2026-12-23)

**Symptômes**, tous reproduits dans la vraie page :
- compiler (⌘B, ou la compilation automatique) pendant qu'une vieille version
  était affichée (`‹`) **écrivait la vieille version** par-dessus le document ;
- sur un disque lent, les mots de l'auteur passaient pour ceux de l'agent, et un
  paragraphe pouvait être doublé, à l'écran et dans le fichier ;
- un bouton de souris relâché hors de la fenêtre : le texte de l'agent restait
  en attente ; ⌘S l'écrasait, puis son arrivée effaçait les mots tapés ;
- le fichier supprimé ailleurs, ou une réponse perdue, bloquait ⌘S pour de bon.

**Règles** (`gallery/src/studio/core/document_session.ts`)
- Une seule écriture à la fois ; la suivante part avec la date que la précédente
  a reçue. Deux ⌘S pendant une écriture n'en font qu'une de plus.
- Une sonde qui croise une écriture ne conclut rien : elle a pu lire le fichier
  avant, et la date après.
- Un texte envoyé sans réponse reste **le nôtre** : retrouvé sur le disque, il
  n'est ni un conflit, ni une écriture d'agent.
- `getText()` rend le document **tel qu'il sera enregistré**
  (`diff.documentText()`), jamais ce que l'écran montre : `cm.getValue()` peut
  être une vieille version. Tout ce qui écrit (enregistrer, compiler, brouillon)
  passe par là.
- `busy()` : une vieille version affichée ou une sélection en cours suspend la
  sonde. Le texte de l'agent entre à la sonde suivante, jamais sous le geste.
- Une touche termine le geste de souris resté ouvert (`settleBeforeInput`,
  `studio_editor.ts`) avant d'être traitée.
- Les fins de ligne Windows sont rendues au fichier comme elles étaient ;
  l'éditeur, git et le journal ne comparent que des « \n ».
- Deux vues du même document : la même écriture ne se raconte qu'une fois
  (`VersionJournal.absorb`) ; sinon l'auteur aurait à accepter ses propres mots.
- Chaque demande a une limite de temps (`document_disk.ts`).

**Vérification** : `document_session.test.mts` ;
`document_session_simulation.test.mts` joue des séances au hasard (frappe, ⌘S,
agent, disque lent, réponses perdues, vieilles versions) et compte chaque mot ;
la fin de `unsaved_buffers.spec.ts` rejoue les pannes dans la page.

## 28. Une erreur LaTeX se lit dans `main.log`, pas dans ce que latexmk affiche (2026-12-23)

**Symptômes**, sur une thèse en chapitres :
- la faute du chapitre 3 soulignait la même ligne du chapitre 5, seul ouvert ;
- recompiler sans rien changer après un échec vidait la liste : latexmk ne
  relance pas TeX, il dit seulement « Nothing to do » ;
- des centaines d'avertissements déjà réglés : la sortie de latexmk empile
  toutes les passes, et la première ne connaît aucune référence ;
- une virgule oubliée dans le `.bib` : « échec », sans dire où.

**Règles** (`rust/crates/atelier-tex/src/log.rs`, `read_compile`)
- Lire le journal que TeX annonce (« Transcript written on … »), jamais la
  sortie de latexmk : il ne contient que la dernière passe, et il est encore là
  quand rien n'est recompilé. La bibliographie a le sien (`.blg`).
- latexmk part avec `-file-line-error` (chaque erreur nomme son fichier) et
  `max_print_line=1000` (sans quoi TeX coupe les noms de fichiers et les
  messages à 79 caractères).
- Un avertissement ne nomme pas son fichier : on le déduit des parenthèses que
  TeX ouvre et ferme. Si elles ne tombent pas juste, l'avertissement reste, son
  lien disparaît : mieux vaut pas de lien qu'un lien vers un autre chapitre.
- Une compilation ratée donne toujours au moins une erreur.
- `file` est ce que TeX écrit ; `name`, `source` et `sameFile` s'ajoutent **par
  requête** (`link_issues`), car une compilation répond à plusieurs panneaux.
- Côté page, on ne souligne que `sameFile` ; les autres s'ouvrent par
  `atelier-open-file`. Aucune lecture de journal en JavaScript.

**Vérification** : `atelier-tex/src/log.rs` (extraits de vrais journaux), `http_smoke.rs`
(faux latexmk, deuxième compilation « Nothing to do ») et
`latex_compile_errors.spec.ts` (deux chapitres, une seule ligne soulignée).

## 29. « Texte fluide » : le curseur ne doit jamais se trouver dans un blanc caché (2026-12-23)

Symptôme : en mode « texte fluide » (réglage de départ des `.tex`), taper
« ␣Ajout. » à la fin d'une ligne de source donnait `Phrase une. \nAjout.Phrase
deux.` ; écrire « Ajout ici. » au-dessus d'une ligne coupait la phrase en deux
dans le fichier ; effacer le premier mot d'une ligne puis en écrire un autre le
collait au suivant. Chromium et WebKit pareil.

Cause : le raccord entre deux lignes cachait TOUS les blancs entre leurs mots.
L'espace qu'on venait de frapper y entrait, le curseur de l'éditeur se trouvait
à l'intérieur d'un morceau remplacé, le navigateur posait le sien de l'autre
côté, et la lettre suivante partait là.

**Règles** (`cm6/fluid_text.ts`) :
- Seuls le saut de ligne et le retrait de la ligne suivante sont remplacés. Les
  blancs en fin de ligne restent du texte ordinaire.
- Un curseur laissé dans un blanc par un effacement (`held`) garde visibles les
  blancs qui le suivent, jusqu'à ce qu'il parte.
- `atomicRanges` est un ensemble à part : une touche passe ou efface ce qui se
  lit comme un seul espace.
- Un widget qui remplace du texte rend `ignoreEvent() { return false; }` : sinon
  un clic dessus échappe à l'éditeur et le curseur n'arrive qu'après coup.
- Ce qui est en train d'être tapé reste un moment ouvert (`$`, `\(`, `{`,
  `\begin{i`) : il ne protège que son paragraphe. Sinon tous les paragraphes
  plus bas se défont à la première touche, et le texte saute (315 px mesurés).
  Un environnement ne va plus loin que si son `\end` vient vraiment.
- Le préambule (jusqu'à `\begin{document}`) et une formule `$$…$$` sur sa propre
  ligne ne sont jamais de la prose : leurs lignes restent comme elles sont.
- Une touche ne relit que son paragraphe (`reread`) ; tout le document n'est relu
  que si la ligne porte un `\begin` ou un `\end`. L'essai unitaire compare,
  après des retouches au hasard, cette lecture à celle du document entier :
  toute règle ajoutée à `readParagraph` y passe.
- Pour vérifier un changement ici : des gestes au hasard au clavier dans la
  vraie page, et après chaque lettre `source = avant + lettre au curseur`.

Même symptôme de lenteur, autre cause : la gouttière demande à chaque touche où
se plie chaque ligne visible, et `trimTrailingBlank` copiait pour cela la section
ou le document entier. Avec les deux, taper à la fin d'un `.tex` de 877 Ko
prenait plus de temps que la frappe : jusqu'à trois secondes de retard à l'écran
(17 ms après la correction). Un chapitre de 80 Ko ne montre rien de tout cela :
essayer aussi un manuscrit entier, et taper vers sa fin.

## 30. Du texte au PDF et retour : SyncTeX dit seulement où chercher (2026-12-23)

Symptôme : un clic dans le PDF posait le curseur sur la bonne ligne une fois sur
deux et presque jamais sur le mot cliqué ; du texte ajouté sans recompiler
décalait tout ; le repère bleu sautait au numéro en bas de la page d'avant.

Cause : SyncTeX ne connaît que des LIGNES, celles du texte tel qu'il a été
compilé. Un paragraphe de thèse tient souvent sur une seule ligne de source :
vingt lignes du PDF, un seul numéro. Et TeX compose l'en-tête et le pied en
lisant déjà la suite : ils portent la ligne du paragraphe d'après.

**Règles**
- Le mot se retrouve par le TEXTE : quelques mots autour du clic, repliés
  (accents, ligatures, commandes) puis cherchés près de la ligne annoncée
  (`features/latex/sync_words.ts`, sans DOM : tout s'y essaie dans Node). SyncTeX
  ne sert plus qu'à dire où commencer.
- Ce qui n'est pas un mot de la source (un numéro de citation, de figure,
  d'équation) mène à la commande écrite entre les deux mots voisins, jamais au
  premier nombre pareil des environs.
- Une ligne se traduit du texte compilé vers celui de l'écran et retour
  (`followLines()` de l'éditeur). Le repère change quand la compilation RÉPOND,
  pas quand le PDF s'affiche : SyncTeX lit le fichier du disque.
- Le texte d'une page se lit avec la matrice de SA vue : une page en paysage
  (`pdflscape`) a ses coordonnées tournées, et celles de SyncTeX y sont fausses.
- Ne jamais attendre une page sans limite (`soon`, 600 ms) : un PDF en cours de
  remplacement ne répond pas, et le clic suivant attendrait derrière.
- Un passage déjà sous les yeux ne fait défiler personne, et le PDF qu'on vient
  de cliquer ne suit pas le curseur que ce clic a posé : la main qui continue de
  faire défiler se faisait ramener en arrière 350 ms plus tard.
- Le suivi du curseur part tout seul, 350 ms après un déplacement : il ne coupe
  jamais un clic dont SyncTeX cherche encore la ligne (`gesture`, `pdf_sync.ts`).
- Un fichier que LaTeX fabrique (`.toc`, `.bbl`, `.aux`…) ne s'ouvre jamais.
- Côté serveur (`synctex.rs`), un point de l'en-tête ou du pied n'est rendu que
  si la ligne n'a rien d'autre (`left_behind`, `page_body`).

Pour vérifier : des mots tirés au hasard dans une vraie thèse, dans les deux
sens, à jour puis avec des lignes ajoutées sans recompiler. Un document de deux
pages ne montre rien. WebKit aussi : c'est lui qui a montré le PDF ramené en
arrière.

## 31. Le diff te laisse où tu lis : une rangée tenue, jamais un `scrollTop` (2026-12-23)

Symptôme : accepter ou refuser un passage au milieu d'un chapitre renvoyait au
tout premier passage, compteur bloqué à « 1 / 63 ». Quand l'agent écrivait, la
phrase en cours partait de 277 pixels (1 061 sans « Texte fluide ») ; fermer le
diff montrait une image au mauvais endroit, puis la page glissait.

Cause : chaque décision reconstruit la revue, et la revue se plaçait sur son
premier passage. Ailleurs, on remettait le même `scrollTop` (le texte ajouté
au-dessus poussait donc la ligne lue), ou l'on corrigeait deux images trop tard.

**Règles**
- Tout ce qui change la page (texte de l'agent, revue, largeur de ligne, éditeur
  visuel) passe par `place.hold(…)` : la rangée du CURSEUR si on la voit, sinon le
  début du paragraphe au milieu de l'écran, est remise à sa hauteur avant que
  l'écran ne soit repeint (microtâche, puis `measureNow`). Pendant une décision,
  c'est le texte juste au-dessus du passage qu'on tient (`holdPassage`).
- Ne jamais comparer deux `scrollTop` : CodeMirror réestime ce qui n'est pas
  dessiné, et le nombre change de plusieurs centaines sans que rien ne bouge à
  l'écran. Un essai relève la hauteur d'une rangée APRÈS chaque image peinte
  (message posté depuis `requestAnimationFrame`).
- En « Texte fluide », `lineBlockAt()` rend le PARAGRAPHE entier, coupé en ancien
  texte, texte et décision : la boîte d'un passage se lit dans ces morceaux
  (`boxOf`), sinon la vue défile de 300 à 900 pixels pour rien.
- Aller à un passage ne fait défiler que s'il n'est pas déjà visible en entier
  (`reveal`). Le passage courant suit le défilement, et une touche ne décide
  jamais un passage hors de l'écran : elle le montre d'abord.
- En Lecture l'éditeur est caché : c'est elle qui dit quelles lignes on voit
  (`shownLines`). Écrire `scrollTop`, même à sa propre valeur, arrête un
  défilement doux en cours.
- En Lecture, la page qui défile vers un passage compte pour ce passage (`heading`),
  tant qu'elle s'en approche. Trois pièges. Le défilement d'avant court encore une
  image ou deux après qu'on en a demandé un autre : s'éloigner au départ ne veut pas
  dire qu'on a emmené la page ailleurs. Un passage déjà à l'écran n'arrête pas une
  page qui s'en va : il faut l'y rappeler. Et une page qui se recale puis repart
  (`resume`) garde ce qu'elle savait de sa route. Chromium sous Linux ne montre pas le
  premier, sauf avec `--disable-lcd-text --enable-prefer-compositing-to-lcd-text`,
  qui le font défiler à part de la page, comme sur le Mac.
- Une ligne de plus de 20 000 caractères n'est pas dessinée en entier et sa
  hauteur est devinée, parfois à zéro : `fluid_text.ts` coupe un paragraphe
  démesuré en blocs de 10 000.

Pour vérifier : `latex_diff_place.spec.ts` (Chromium et WebKit), et des décisions
au hasard dans un long chapitre, la hauteur du texte au-dessus relevée à chaque
image.

## 32. Un passage : un paragraphe entier, un seul alignement, et seul ce passage se relit (2026-12-23)

Symptôme : une figure ajoutée avant une autre se lisait à cheval sur les deux
(de son `\centering` au `\begin{figure}` suivant). Un paragraphe retiré se mêlait
à son voisin retouché. Refuser rendait parfois une phrase en double, ou collait
ton paragraphe à celui qui revenait. Sur 327 passages, chaque décision arrêtait
l'écran une demi-seconde.

Causes : deux alignements différents, l'un pour l'écran, l'autre pour savoir qui a
écrit quoi ; un écart calculé en caractères, alors que deux figures commencent et
finissent par les mêmes lignes ; tout le texte relu à chaque décision.

**Règles** (réécrites le 2026-12-24 ; le détail de la revue d'un .tex est au §39)
- L'écran et le refus partent du même écart (`text_diff.ts`) : les lignes d'abord,
  les paragraphes ensuite, les mots seulement à l'intérieur d'un paragraphe
  (`passages.ts`). Deux alignements finissent toujours par se contredire.
- D'une frappe à l'autre, reprendre la lecture d'avant : `Passages` ne relit que les
  paragraphes qui ont bougé, `written()` ne relit pas ce que l'agent a fait.
- Un fichier de code garde `unifiedMergeView`. Mis à jour sur place, il conserve les
  vieux blocs (rangés par changement, avec le texte d'avant) : reconfigurer la revue
  en entier.
- Verrouiller la frappe pendant une décision : `readOnly`, jamais `editable`. Une
  page non éditable perd le clavier, et la lettre suivante ne va nulle part.

Pour vérifier : `review_passages.test.mts` joue la vraie revue sur des histoires au
hasard, avec des phrases répétées et des figures bâties pareil. Un texte où toutes
les lignes sont différentes ne montre rien. Changer la graine après une retouche.
Reste ambigu : deux paragraphes identiques qui se suivent, dont l'un s'en va.

## 33. Une sélection garde les mots choisis, ou disparaît avec eux (2026-12-23)

Symptôme (Thierry) : « quand l'agent a fait une modification au texte et que je
retourne dans latex et je sélectionne du texte, ça va sélectionner tout le texte ou
le paragraphe ». Rejoué à la souris : 33 lettres choisies en devenaient 424 dans
l'éditeur, 82 000 en mode Lecture (tout le chapitre), et 6 000 dans le volet PDF.

Cinq causes, dont deux propres au mode Lecture et une au PDF :
1. **CodeMirror suit une plage par ses deux bouts** (`SelectionRange.map`). Prise à
   l'intérieur d'un texte remplacé, elle se retourne et couvre tout le texte neuf.
   Un écart lettre à lettre n'aide pas : deux phrases sans rapport ont toujours
   quelques lettres communes, où un bout s'accroche.
2. **Le texte de l'agent arrivait après le retour dans la page.** Un onglet caché
   ne sonde pas le disque, et le rythme est de deux secondes : le premier geste
   était déjà commencé.
3. **En Lecture, la sélection tient aux nœuds de la page.** Retirer un nœud, ou
   seulement le déplacer, renvoie le bout qu'il portait au niveau du dessus. Pour un
   paragraphe réécrit, `updateBlocks` retirait et reposait tous les suivants.
4. **En Lecture, ce qui n'est pas la prose est au bout du document.** Une note en
   marge, une pastille, le plan, la barre : la souris passe dessus, et le navigateur
   choisit tout jusque-là.
5. **Sur une page du PDF, il n'y a de texte que sous les lettres.** pdf.js pose un
   morceau transparent par bout de ligne. Entre deux, sur un interligne, une marge ou
   le gris, le navigateur va jusqu'au bout de la page.

**Règles**
- Une seule règle dans les deux vues, `keptRange` (`core/kept_range.ts`) : il reste
  au moins la moitié du texte choisi, et il fait au moins la moitié de la plage.
  Sinon un curseur. L'éditeur la pose par `selectionKeeper` (un
  `transactionFilter`), la Lecture par `prose.keep`.
- Un texte venu d'ailleurs se compare mot à mot (`diffTokens`), jamais lettre à
  lettre : les deux morceaux restent justes, et cinq paragraphes réécrits coûtaient
  125 ms d'arrêt.
- Relire le disque passe par `watchDisk` : au rythme, et dès qu'on revient (onglet,
  fenêtre, souris qui entre).
- En Lecture, un bloc intact ne quitte jamais la page : retirer d'abord les blocs
  périmés, insérer ensuite. Rien ne se redessine bouton enfoncé.
- Un élément qui flotte sur la prose laisse passer la souris pendant un geste
  (`html.tex-choosing`, dans `latex_studio.css`) : l'ajouter à cette liste. Hors de
  la prose, la sélection va au texte affiché le plus proche (`settle`).
- `user-select: none` ne protège pas un geste qui PART de la barre : WebKit commence
  alors au texte le plus proche. C'est `mousedown` qu'il faut empêcher.
- Dans le volet PDF, c'est nous qui disons quelle lettre est sous la souris
  (`pdf_selection.ts`) : la plus proche, dans sa colonne et dans sa ligne. Le geste
  est à nous dès `mousedown` : empêcher `mousemove` n'arrête aucun des deux moteurs.
  En échange, plus rien n'amène le clavier dans le cadre. Sans `win.focus()`, il
  reste dans le chat, et « copier » ne copie rien.
- Ce qu'on pose sur une feuille (pastille, repère) est en `user-select: none` : son
  numéro se copiait au milieu d'un texte qui passe d'une page à l'autre.
- Une page en paysage (`pdflscape`) est une page droite affichée tournée : sa couche
  de texte tourne par `data-main-rotation`, dans `latex_studio.css`.

Pour vérifier : `latex_selection.spec.ts` et `latex_pdf_selection.spec.ts` tracent à
la vraie souris, avant, pendant et après une écriture de l'agent. Un test qui pose la
sélection par programme ne voit ni la cause 2, ni la 4, ni la 5.
Vider la sélection avant chaque nouveau tracé : appuyer dans du texte déjà choisi
commence le glisser-déposer du navigateur, et la sélection ne bouge pas (Linux) ou se
vide (Mac).

## 34. D'une vue à l'autre, la même phrase à la même hauteur (2026-12-23)

Symptôme, sur une thèse de 357 pages : le volet PDF s'ouvrait à la page 316 quand on
écrivait la page 174, et revenait à la page 1 après la Lecture. La Lecture, elle,
s'ouvrait à la fin du chapitre. Ouvrir le volet poussait la phrase lue de 20 à 400
pixels, parfois hors de l'écran.

Quatre causes :
1. **`#right` est un seul panneau, que le PDF et la Lecture se partagent.** Le
   défilement de l'un devenait celui de l'autre, et une réponse de SyncTeX arrivée
   pendant la Lecture la renvoyait en haut.
2. **Un volet fermé n'a pas de largeur.** Les feuilles s'y mettaient en page quand
   même, larges d'un pixel, et le défilement gardé ne voulait plus rien dire.
3. **Le source et la prose n'ont pas les mêmes lignes.** Seuls les mots sont communs.
4. **Quand on apprend que la largeur a changé, le texte s'est déjà replié** : il est
   trop tard pour regarder où l'on lisait.

**Règles**
- Hors de l'écran (`pdfOnScreen`), le PDF ne se met pas en page et ne défile pas. Un
  PDF recompilé entre-temps devient le document courant, ses feuilles attendent.
- À la première ouverture, le PDF paraît d'emblée au passage du curseur. Il attend la
  réponse 600 ms au plus (`soon`) : au-delà il paraît au paragraphe, et le suivi du
  curseur finit le chemin. Ensuite, on garde la page lue et la part de cette page,
  jamais un `scrollTop` : une feuille mesurée en la dessinant change la hauteur de
  toutes les suivantes (`sizePage`).
- Une feuille est large et haute d'un nombre entier de pixels, et son dessin a
  exactement sa taille (`sheetWidth`). À cheval sur deux pixels, le navigateur l'étire
  d'une rangée : tout le texte de la page en sort flou, avec des traits en moins.
- `scrollbar-gutter: stable` est sans effet dans WebKit sur une barre au style
  d'Atelier. Le volet prend donc sa barre avec les premières feuilles (`.pdf-paged`),
  sinon elles sont dessinées 6 px trop larges, puis rétrécies.
- La Lecture tient sa place par `createReadingPlace` : `show`/`here` pour passer
  d'une vue à l'autre par les mots (`samePassage`), `hold` autour d'un redessin,
  `settle` quand la prose change de taille toute seule, `stayOn` quand on vient de
  toucher un bloc.
- L'éditeur retient à chaque défilement la rangée qu'on lit (`onResize` de
  `held_place.ts`) et la remet quand sa largeur change.
- Aller à une ligne passe par `place.go`. Demandé dans la même image qu'un volet qui
  s'ouvre ou se ferme, un `scrollIntoView` ordinaire était défait aussitôt : la
  largeur changeait, et l'ancienne place revenait. Trouvé par la CI du Mac, d'où
  l'air d'un essai instable.
- Corriger un défilement par un nombre ENTIER de pixels, arrondi au plus proche.
  WebKit coupe les fractions : à chaque écriture de l'agent il manquait un demi-pixel,
  toujours du même côté, et la phrase descendait. Ce qui reste se rend à la
  correction suivante (`steady`, `owed`).
- Corriger dans un `ResizeObserver`, jamais dans un `requestAnimationFrame` : il passe
  après la mise en page et avant le dessin, donc le mauvais endroit n'est jamais peint.
- `overflow-anchor: none` sur `#right`. Chromium corrige de lui-même, WebKit non : sans
  cette ligne, les deux corrections s'ajoutent dans l'un des deux.
- Onglet caché : dans Chromium les boîtes tombent à zéro et le `ResizeObserver` sonne ;
  dans WebKitGTK rien ne change. `document.hidden` reste faux dans les deux. Ne rien
  mesurer quand `clientHeight` est nul, et redessiner au retour.

Pour vérifier : `latex_place.spec.ts` suit un mot à l'écran, à chaque image PEINTE.
Pour cela, mesurer dans `requestAnimationFrame` puis de nouveau dans son propre
`ResizeObserver`, créé en dernier : la première mesure seule montre des places que
personne n'a vues.

## 35. Une thèse entière dans la Lecture : l'écran d'abord, le reste par tranches (2026-12-23)

Ouvrir la Lecture d'une thèse d'un seul fichier (877 Ko, 1 300 blocs) figeait la
fenêtre 2,7 secondes dans WebKit, la rouvrir 2 secondes ; un chapitre, 0,5 et 0,3.
Chromium n'en montrait presque rien : ces gels se mesurent dans WebKitGTK.

**D'où vient le temps, dans WebKit**
- Chaque police de KaTeX qui arrive en retard refait le style et la mise en page de
  TOUTE la prose. Elles se chargent ensemble, quand la page est calme (`formulaFonts`).
- Un bloc qui remonte remet en page une bonne part des suivants : ses voisins « évitent
  les flottants » et leurs marges se mêlent. D'où `display:flow-root;width:100%` sur
  chaque bloc direct, et des marges portées par le bloc lui-même (`eq-first`, `eq-last`).
- `reading.lang = …`, même à la même valeur, refait le style de toute la prose. Poser
  un élément entre ses blocs aussi : les notes de marge et les pastilles vivent dans
  deux calques, après elle.
- Remplacer un paragraphe par un autre élément dérange tous les suivants. Un
  paragraphe retouché garde son élément et change de texte (`updateBlocks`).

**Le texte loin de l'écran attend son tour** (`reading_rest.ts`)
- Un bloc endormi porte `.tr-rest` et une hauteur écrite, connue ou estimée. L'écran et
  ses abords (une demi-hauteur de chaque côté) se réveillent avant de paraître, le
  reste par tranches d'une dizaine de millisecondes, du plus proche au plus loin.
- Rien ne bouge : l'écart d'un réveil est repris par le bloc endormi le plus loin du
  même côté. Il se mesure sur la page (haut et bas du bloc lu), pas bloc par bloc : une
  figure sans image change aussi de marges.
- Ce que le défilement corrige est un nombre entier de pixels ; la fraction qui manque
  est due à la correction suivante. L'événement de défilement qui suit une correction
  n'est donc pas un geste : reprendre le repère à ce moment-là l'oublie, et la phrase
  lue glisse de plus d'un pixel en quelques réveils (`ours`, `reading_place.ts`).
- Ne JAMAIS mesurer dans un bloc endormi. Passer par `boxOf` (le cadre du bloc), ou
  appeler `rest.around(bloc)` avant. `#texread[data-resting]` dit qu'il en reste.
- Avant ce qui remettrait toute la prose en forme (police, largeur, réouverture),
  `lieDown` la rendort ; avant de la cacher, `remember` retient ses hauteurs.
- `content-visibility` n'existe qu'à partir de Safari 18. Sans lui, tout se met en forme
  d'un coup, comme avant.

Pour vérifier : `latex_reading_rest.spec.ts` filme ce qui est peint et compare la page
finale à celle qu'on aurait eue sans attendre. `latex_reading_rest.test.mts` rejoue les
mêmes gestes sur une mise en page imitée.

## 36. La Lecture lit le LaTeX, et ses mots mènent à la source (2026-12-23)

Symptômes : du texte disparaissait ou sortait dans le désordre (130 et 1 275
passages sur 995 vrais fichiers), une ligne de `%%%%%` figeait la page, une note
posée en Lecture tombait trois fois sur dix sur un autre mot.

**Le lecteur** (`reading_source.ts` coupe la source en blocs, `reading_commands.ts`
connaît les commandes, `reading_render.ts` écrit la page)
- Un argument se lit accolade par accolade (`argumentsAt`), jamais avec une
  expression régulière : elle s'arrête à la première accolade fermée. Une
  répétition où deux branches se recouvrent (`(?:\s|%.*)*`) ne finit jamais sur une
  ligne de `%`.
- Une commande inconnue se montre telle qu'elle est écrite, avec ses arguments ; d'un
  environnement inconnu, le contenu se lit entre ses deux bornes. Rien ne disparaît.
- Un élément porte la ligne d'où il vient (`data-line`), en ordre croissant dans la
  page : `lineIndex` y cherche par moitiés.
- Les étiquettes des autres chapitres viennent de `reading_context.ts` (300 fichiers
  au plus, chacun lu une fois).

**Du mot affiché au mot écrit, et retour** (`reading_words.ts`)
- La page et la source se coupent en mots avec la MÊME règle, puis se comparent
  comme deux versions d'un texte (`diffLists`). Chercher les mots affichés dans la
  source tombe sur la première occurrence, souvent la mauvaise.
- Une citation, une formule, un renvoi se prennent en entier.
- Une marque du diff porte sa place et le texte pour lequel elle est faite. Entre une
  écriture et son nouveau rendu, celles d'avant restent : rien ne clignote.
- Une barre de coupe et ce qu'elle a déplié restent d'un rendu à l'autre
  (`reading_cuts.ts`) ; seul un paragraphe réécrit perd la sienne.

**Les notes dans l'éditeur** (`annotations.ts`)
- Après une écriture de l'agent, une note se cherche d'abord là où sa marque a suivi
  le texte, puis à sa place gardée, puis au plus près. Au chargement, ou quand le
  serveur vient de la replacer, sa place gardée passe d'abord.
- Une note dont le paragraphe n'a pas bougé n'est pas refaite : la refaire volait le
  clic en route et la réponse qu'on tapait. Refaite, elle reprend cette réponse, le
  curseur et le clavier.
- Une note neuve se pose sur ce qui est resté allumé (`draft()`), pas sur les lignes
  relevées quand la boîte s'est ouverte : l'agent a pu écrire au-dessus entre-temps.
- Cent marques se posent en un geste (`marksTogether`) : une mise à jour de
  l'éditeur, pas quatre par note.
- Dans WebKit, une image où la mise en page change repasse sur TOUS les
  `CSS.highlights`, même loin de l'écran (400 plages : 40 à 50 ms de plus). Défiler
  n'en souffre pas.

Pour vérifier : `latex_reading_render.test.mts`, `latex_reading_words.test.mts`,
`latex_notes.spec.ts`. Un changement du lecteur s'essaie sur de vrais fichiers, pas
sur les exemples qu'on a en tête.

## 37. Une image que le texte contourne décide de la coupe des pages, et la coupe décide d'où est l'image

Vécu en ajoutant l'habillage au Word (`docx_wrap.ts`, `docx_nest.ts`, `docx_studio.ts`).
Règles relevées dans LibreOffice sur des documents d'essai, pas vérifiées dans Word.

- **La page ne dépend que du document, jamais du chemin des gestes.** Le texte se coupe
  d'abord sans ses images ; la feuille de chacune se cherche ensuite à partir de rien
  (`restless`). Repartir du dernier résultat laissait deux pages différentes pour le
  même document, selon l'ordre des retouches.
- **Une image reste sur la feuille de la ligne qui porte son ancre**, sans sortir du
  papier. Si elle pousse son paragraphe hors de la page, il part en entier avec elle,
  et son titre aussi (`sent`). Celle du paragraphe suivant qui remonte en tête de feuille
  garde sa place (`air`) : sans cette règle, les deux coupes alternaient sans fin.
- **Un morceau qui porte une image habillée perd ses sauts de page pendant qu'on le
  mesure** (`isBare`). Éveillé, il ne se mesure que dans une passe : sinon le saut
  disparaît de l'écran. Endormi, sa feuille se cherche sur une coupe que la page ne voit
  pas (`hunt`, `unseen`).
- **Un morceau ne se coupe jamais entre une image et les lignes qu'elle touche** (`pack`,
  `halve`). Une image collée à la frontière de deux morceaux figeait l'ouverture d'un
  document de 200 pages.
- **La dernière ligne d'une feuille est aussi haute que le saut** (`.d-strut`) : tout ce
  qu'on réserve entre elle et la feuille suivante la pousse ou la rétrécit.
- **Un élément vide qui a une hauteur arrête le curseur**, dans les deux moteurs : la cale
  qui écarte une ligne (`.d-pad`) a une hauteur nulle et pousse avec sa marge.
- **À deux zooms, une ligne peut se replier ailleurs** (arrondi au sous-pixel) : ne comparer
  deux dessins qu'au même zoom.
- **Un geste qui montre l'objet avant de l'écrire** (grille d'un tableau, image tenue,
  équation ouverte) passe par `sketch` : la page suit toujours `model`, et une seule
  opération part à la fin.

Verrouillé par `docx_habillage.spec.ts` (dont soixante pages pleines d'images, et des
gestes au hasard comparés à une page neuve), `docx_wrap.test.mts` et `docx_pages.test.mts`.

## 38. La page du Word est celle de Word : largeur, hauteur et espaces ne se devinent pas

Vécu en comparant le Word d'Atelier à LibreOffice, ligne par ligne, sur quatorze documents
d'essai : de 34 à 90 % des lignes y finissaient au même mot, de 93 à 100 % aujourd'hui (sauf
en texte justifié). Les règles viennent de mesures faites dans Word par wordcraft (MIT ou
Apache 2.0) ; elles n'ont pas été revérifiées ici dans Word lui-même.

- **La hauteur d'une ligne vient de la police, pas du navigateur.** Elle se calcule dans
  `docx_spacing.ts` à partir des mesures de la police (`layOf`), même quand cette police
  manque sur la machine. `line-height:normal` donnerait un autre nombre dans chaque moteur.
- **WebKit tronque la hauteur de chaque ligne au pixel entier.** À 100 %, une ligne de
  Times 12 fait 18,4 px et en perd 0,4 : une ligne par feuille. La parade est dans
  `docx_studio.css` (`--lh`, `--rest`, `--row`, `--rise`) : la ligne a une hauteur entière, et
  le reste est rendu en soulevant ses lettres. Une règle `line-height` de plus dans la page
  la casse.
- **Un élément posé dans la ligne avec sa propre hauteur ouvre cette ligne**, même vide.
  Exposant, appel de note, pastille d'une citation, équation : `line-height:0`.
- **Le blanc d'un interligne multiple va sous les lettres**, celui d'un interligne fixe
  au-dessus. La dernière ligne d'une feuille n'a besoin que de ses lettres, pas du blanc.
- **`look.before` et `look.after` disent ce que le document écrit ; `spaceOf()` dit ce que
  la page montre.** Entre deux paragraphes, Word garde le plus grand des deux espaces, aucun
  entre deux du même style qui le demandent, et un paragraphe que la vue cache ne compte pas.
  Le moteur (`spaces.rs`) et le panneau (`spacesOf`) rejouent les mêmes cas, dans
  `tests/fixtures/espaces.json` : une règle qui change, change des deux côtés.
- **En haut d'une feuille, l'espace avant disparaît**, sauf si le paragraphe commence par un
  saut de page, ou s'il porte « saut de page avant » dans un document d'avant Word 2013
  (`compat.mode` sous 15).
- **Word ne rapproche deux lettres (AV) que si le document le demande.** Les navigateurs le
  font toujours : `font-kerning:none`, puis `normal` là où `w:kern` le dit.
- **WebKitGTK arrondit la largeur de chaque lettre au pixel** (relevé en 2.52.6, aucun réglage
  n'y change rien). Sous Linux, une ligne peut donc finir à un autre mot, et le même document
  compter 326 feuilles à un zoom et 331 au suivant. Aucun essai ne doit compter les feuilles
  de deux zooms dans un texte qui se replie seul.

Verrouillé par `docx_fidele.spec.ts` (hauteurs en points, dans les deux moteurs),
`docx_spacing.test.mts` et `spaces.rs`.

## 39. La revue compare ton texte au même texte sans l'agent (2026-12-24)

Symptômes : trois paragraphes retouchés de suite ne faisaient qu'un passage, à
prendre ou à refuser en bloc. Ce que Thierry tapait pendant une revue s'y montrait
comme un changement à décider, et « Tout refuser » l'effaçait. Un paragraphe déplacé
se lisait supprimé puis ajouté.

**L'état d'une revue, c'est deux textes** : celui qui est ouvert, et le même sans ce
que l'agent y a fait et qui reste à décider (`textWithoutAgent`, `review_authors.ts`).
- L'agent écrit : le second ne bouge pas. L'auteur écrit : les deux bougent.
- Refuser un passage : le texte ouvert y reprend le second. Accepter : l'inverse.
- Le second se REFAIT à partir du journal (dernière décision, écritures de l'agent
  depuis, texte ouvert), jamais de touche en touche : un état tenu à la main dérive.
- Tout le reste en découle. Une règle spéciale de plus dans l'affichage ou dans une
  décision est le signe que ce second texte est faux : c'est lui qu'il faut corriger.

**Ce qui est à toi, ce qui est à l'agent** quand vous écrivez au même endroit
- Une phrase à toi reste, même au milieu d'un paragraphe de l'agent. Une phrase
  mêlée va à celui qui en a écrit le plus.
- Une ligne que tu as écrite seul est à toi, même sans point : un commentaire, une
  rangée de tableau, un `\label`.
- Une figure, une liste, une équation de l'agent reste debout s'il y a de ta prose
  dedans ; sinon elle part avec tout ce qu'elle contient.
- Un paragraphe ou une phrase que tu déplaces emporte son ancien texte : la retouche
  de l'agent y reste à décider.
- Rien ne se colle derrière un `%`.
- Dans un fichier de code, la phrase est une LIGNE, gardée avec son retrait
  (`diffCode`, `assembleCode`). La lire comme de la prose collait un commentaire au
  bout d'une autre ligne. Les extensions qui se lisent en prose sont dites une fois,
  dans `surfaces/latex.ts`.

**L'écran** (`tex_review.ts`, `review_row.ts`, `review_anchored.ts`)
- Un passage se nomme par son RANG. Sa position change à chaque lettre, et deux
  passages peuvent commencer au même endroit (un paragraphe retiré devant un autre).
- La rangée de décision s'assoit sur la ligne vide qui suit : elle n'ajoute rien à la
  page. Elle garde ses boutons quand le rang change (`updateDOM`), sinon le clic en
  cours se perd.
- Une décoration en bloc vient d'un `StateField`, jamais d'un `ViewPlugin`. Une
  décoration posée sur un début de ligne caché par « Texte fluide » ne se dessine pas.
- Les `eventHandlers` de CodeMirror ne reçoivent pas ce qui se passe dans un widget
  (`ignoreEvent`) : pour suivre la souris sur l'ancien texte, écouter `contentDOM`.
- Le style de l'ancien texte est dans `latex_studio.css` : sans `unifiedMergeView`,
  `@codemirror/merge` n'apporte plus le sien.

**La liste, la carte, « Accepter la section »** (`review_outline.ts`, `review_list.ts`,
`review_map.ts`)
- Plusieurs passages se tranchent en UN `compose` : deux morceaux qui se touchent se
  posent d'un bloc. L'un après l'autre, ils laissent ou perdent une ligne vide.
- Relire autour de l'endroit touché (`follow`) doit dire la même chose que tout relire
  à neuf. `\vfill`, `\item`, `}` se répètent : deux changements séparés par moins de
  huit mots se relisent ensemble, sinon ils se croisent et la revue ne finit plus.
- Ce qui flotte au bas de l'éditeur demande sa place par `leaveRoom` (`end_room.ts`).
  Un `padding` posé puis retiré d'un coup fait descendre le texte en bas d'un chapitre.

Pour vérifier : `review_authors.test.mts` (histoires à deux, au hasard),
`passages.test.mts` (décider dans n'importe quel ordre rend l'un ou l'autre texte),
`tex_review.test.mts`, `review_outline.test.mts`, `latex_review.spec.ts`,
`latex_review_list.spec.ts`. Quand un cas échoue, écrire d'abord à
la main ce que le texte devrait être : l'attente se trompe aussi souvent que le code.

## 40. Un changement se retrouve sur la page du PDF par ce qui y est imprimé (2026-12-24)

SyncTeX ne connaît que des lignes de la source, et le PDF date de la dernière
compilation : ni l'un ni l'autre ne dit où sont les trois mots neufs. On compare donc
les LETTRES de la source à celles de la page (`printed_letters.ts`, `page_marks.ts`),
sans accents, espaces ni commandes : ligatures, césures, formules et renvois
s'impriment autrement qu'ils ne s'écrivent.

**Ce qu'on a le droit de teinter**
- Une page n'est marquée que si elle imprime la NOUVELLE version du passage. Un PDF
  d'avant reste nu : mieux vaut rien qu'une teinte à côté.
- Des lettres seules ne prouvent pas tout (une virgule, un appel de note, un mot
  retiré). Quand on vient de compiler, `upToDate` dit ce que l'auteur n'a pas touché
  depuis, et cela suffit.
- Le même texte s'imprime plusieurs fois : sommaire, en-tête, liste des figures, deux
  paragraphes presque pareils. Un titre ne prouve rien, une légende se reconnaît au
  texte qui l'appelle, un paragraphe douteux à ses voisins.

**Comment TeX remplit une page**
- Dans l'ordre : l'en-tête, les figures du haut, le texte, celles du bas, les notes, le
  pied ; une colonne après l'autre. Un paragraphe peut finir deux pages plus loin,
  derrière une page de figures (`REACH`).
- `lineno` imprime ses numéros après chaque ligne, babel-french le numéro d'une note au
  pied : ce sont des lettres qui ne viennent pas de la source.
- pdf.js rend une ligne d'un seul morceau. La place d'un mot vient des largeurs de la
  police (`fontExtraProperties: true`, puis `page.commonObjs`), connues seulement une
  fois la page peinte. Dans la page, `toUnicode` est un objet nu : lire `_map`.

**L'écran** (`pdf_review.ts`)
- Les marques entrent AVEC la feuille : celle qui attend hors du volet passe devant
  toutes les autres, et `loadPdf` l'attend (300 ms au plus). Sinon chaque compilation
  montre une page nue un instant.
- On cherche par tranches de 8 ms, la page qu'on voit d'abord. Une lettre tapée ne
  relance la recherche qu'à la pause, et une page aux mêmes marques n'est pas réécrite :
  un volet entier se repeint pour un seul nœud changé.
- Un geste amène l'autre côté (flèches, liste, carte, décision, clic). Rien d'autre :
  ni l'ouverture, ni une écriture de l'agent, ni le défilement de la source. Et un clic
  dans le PDF ne fait jamais bouger le PDF.

Pour vérifier : `page_marks.test.mts` (des pages composées comme pdf.js les rend),
`latex_pdf_review.test.mts` (l'ordre, l'attente, les pauses), `latex_pdf_review.spec.ts`
(l'éditeur et la page ensemble). Régler un seuil sur un seul texte trompe : un chapitre
d'essai aux phrases répétées pousse à refuser, de la vraie prose pousse à accepter. Il
faut les deux, avec de vraies compilations.

## 41. L'aperçu au survol : une clé, sa fiche, et l'infobulle de CodeMirror (2026-12-24)

La souris posée sur une citation ou un renvoi ouvre une fiche (`cm6/link_hover.ts`) ; ce
qu'elle dit vient de la page (`StudioLinks`, `reference_preview.ts`). La clé se lit dans le
texte de l'écran, les fichiers voisins dans `ReadingContext.files`, et seuls les numéros
viennent de la dernière compilation.

**L'infobulle de CodeMirror**
- Dans WebKit elle finit toujours en `position:absolute` : CodeMirror y prend une fiche
  déjà placée pour une fiche décalée, dès sa deuxième mesure. On l'y met d'emblée, pour que
  les essais dans Chromium voient ce que voit l'app. Conséquence : un `overflow:hidden` sur
  `#left` ou `.split` couperait la fiche au bord du volet PDF.
- Un événement né dans une pastille (`ignoreEvent` vaut vrai) n'arrive pas à
  `eventHandlers`. Le survol, lui, arrive : la pastille de l'éditeur visuel porte ses clés
  (`data-key`) et la fiche se place sous la clé, pas sous la pastille (`getCoords`).
- La touche ⌘ se tient aussi quand le clavier est ailleurs dans la page : `keydown` et
  `keyup` s'écoutent sur le document.
- Rien ne s'ouvre bouton tenu, ni sur la clé qu'on écrit (elle a sa liste de suggestions).

**La souris qui s'en va**
- Ne jamais refaire le texte sous la souris. Quand l'élément qu'elle touche est remplacé,
  WebKit n'envoie ni `mouseout` ni `mouseleave` si elle part ensuite d'un coup, au pied de
  la page ou hors du cadre ; Chromium les envoie. La clé se soulignait par une marque de
  CodeMirror, donc dans un `<span>` neuf, et la fiche restait à l'écran. Le trait est
  maintenant un calque (`layer`) posé sur le texte, un par ligne de l'écran.
- CodeMirror n'abandonne une fiche en préparation qu'au `mousemove`, pas au `mouseleave` :
  après l'attente, on regarde si la souris est encore là (`pointer`).
- La fiche naît hors de l'écran, le temps d'être mesurée : un essai attend de la voir
  (`toBeInViewport`) avant de lire sa place.

**Lire du LaTeX avec des expressions partagées**
- `matchAll` part du `lastIndex` de l'expression. Une expression `g` du module qui sert
  aussi à `exec` se remet à 0 avant, ou elle saute les premières occurrences une fois sur
  deux. Le même essai doit lire deux étiquettes à la suite.
- Une étiquette nomme ce qui l'entoure : la légende d'à côté, le point de SA liste (pas de
  celle qui vient de se refermer), et un environnement inconnu seulement si son numéro
  n'est pas celui du titre.
- `\ref{fig:#1}` dans une macro n'est pas une clé.

**Du CSS que Safari 15 refuse en entier** : `text-decoration` avec une épaisseur ou une
couleur, `overflow` à deux valeurs. Écrire les propriétés longues, sinon la règle disparaît
sans un mot sur le macOS le plus ancien qu'on accepte.

Pour vérifier : `reference_keys.test.mts`, `reference_preview.test.mts`,
`latex_hover.spec.ts` (vraie souris, dans les deux moteurs), `latex_suggestions.spec.ts`.

## 42. Une faute de compilation : ce que TeX a dit, et où elle est vraiment (2026-12-24)

`atelier-tex/src/log.rs` lit les journaux ; `atelier-tex/src/fault.rs` relit les sources et dit chaque message en
français, avec le mot en cause, sa place et sa correction. La page montre la liste
(`console_panel.ts`), souligne le mot et propose « Remplacer » (`cm6/compile_faults.ts`).

**TeX dit où il s'est arrêté, pas où est la faute**
- Une accolade ou un `\begin` jamais refermé se signale à la fin du fichier, ou du document
  entier. `line` est la vraie place ; `log` garde celle du journal quand elle diffère, et
  les liens de l'onglet Journal s'y fient.
- Des fautes ne font échouer aucune compilation : `\include` d'un fichier absent
  (`No file x.tex.`), `{` jamais fermée (`\end occurred inside a group`), `.bib` absent
  (seul latexmk le dit). Les lire dans le journal d'un succès aussi.
- Une virgule oubliée dans un `.bib` se signale à la ligne d'après ; un `_` dans un champ,
  dans le `.bbl`.
- Un message qu'on ne sait pas expliquer reste tel quel : jamais de place ni de correction
  devinée. Une règle nouvelle (`RULES`) s'écrit d'après le journal d'un document fautif
  compilé pour de vrai, recopié dans l'essai : la CI n'a pas TeX.

**Le texte bouge pendant que TeX lit**
- Les places sont celles du texte enregistré au départ. Un suiveur part avec la requête
  (`linesRead`) et ne devient celui de la liste (`issueLines`) qu'à la réponse : d'ici là,
  la liste à l'écran parle encore de la compilation d'avant.
- Un mot retouché depuis n'est plus en cause : ni souligné, ni corrigé par une vieille fiche.

**@codemirror/lint**
- Chaque passe (600 ms après une frappe) remplace tout : les fautes vivent dans un champ
  que la source relit. Cette passe ferme aussi la fiche ouverte entre-temps : `hideOn`.
- Une place vide devient un petit triangle dans le texte (`cm-lintPoint`) ; ici on le cache,
  la pastille de la gouttière suffit.
- Toutes les fiches au survol partagent la même bulle : une clé que la compilation n'a pas
  trouvée n'a que la fiche de sa faute (`isAtFault` dans `link_hover.ts`).
- La gouttière des pastilles a une largeur nulle en .tex : elles se posent dans la marge des
  numéros, pour que le texte ne se décale pas quand une compilation en trouve.

Pour vérifier : `cargo test -p atelier-gallery tex_`, `compile_faults.test.mts`,
`latex_compile_errors.spec.ts`.

## 43. Une tabulation mène à un taquet, une table des matières suit ses titres (2026-12-24)

`docx_tabs.ts` connaît les règles de Word, puis les pose dans la page ; `toc.rs` écrit les
tables ; `docx_toc.ts` lit où tombe chaque titre et montre la ligne sous la main.

**Tabulations**
- Une tabulation ne vaut pas une largeur : elle finit au taquet qui la suit, et certains
  taquets tiennent le texte par sa fin, son milieu ou sa virgule. `seat` lit donc la ligne
  affichée, écrit la fin de chacune, puis relit ; à refaire dès que le texte change de largeur.
- Un paragraphe redessiné sans passer par `seat` montre ses tabulations à rien.
- Une ligne justifiée se pose à gauche (`d-tl`), puis `level` la reprend étirée : le navigateur
  élargit aussi la tabulation et les espaces d'avant elle. Ce qu'on leur ôte ferait monter un
  mot de la ligne suivante ; les espaces de la première ligne le reprennent (`--fw`).
- `--fw` tient dans `::first-line`, et WebKit ne remesure rien quand seule cette règle change :
  il garde des lignes fausses. Le millième posé sur le paragraphe (`.d-fw`) l'y oblige.
- En tête de ligne, WebKit donne d'abord à une lettre un rectangle vide, au bout de la ligne
  d'avant : lire le dernier de `getClientRects()`, pas le premier.
- L'alignement peut venir du style : la règle le dit aux tabulations (`tabRule`).
- Les points de suite sont dessinés (`::after`), pas écrits : ils ne sont ni dans le texte ni
  dans la copie, et un clic sur eux ne doit rien toucher.

**Des lignes naissent et partent loin du curseur**
- Le geste qui change un titre refait la table dans la même retouche : tous les rangs qui
  suivent se décalent. `result.moved` dit de combien (`{from, by}`), et les références de la
  réponse sont déjà décalées. Un rang gardé pendant l'attente passe par `samePlace`,
  `shiftPend` ou `track`, jamais par `() => sel`.
- Les lignes ne s'écrivent pas à la main : `writeSel`, `eraseSel` et `deleteKey` refusent
  (`tocOwns`). Un geste neuf qui écrit au curseur passe par l'un des trois.
- Rien ne se joint au bord d'une table (`tocEdge`) : sa première et sa dernière ligne portent
  le début et la fin du champ.

**Les pages**
- Le moteur n'en sait rien. La page les lui dit (`toc_pages`) quand le document est posé
  jusqu'au bout et que rien n'attend sa réponse (`settled`) : avant, elles seraient fausses.
- Elles complètent la retouche d'avant, sans être un geste de plus (`Op::trails`) : un seul ⌘Z
  rend tout. Si cette retouche est déjà dans le fichier, il est trop tard (`Op::lapses`,
  réponse `late`), sauf pour des pages demandées : écrire de soi-même viderait Rétablir.
- Donc jamais à l'ouverture, ni après un Annuler : un document qu'on lit ne se modifie pas.
- Une table reçue de Word ne bouge que si on la met à jour ; la nôtre porte l'étiquette `TAG`.

Pour vérifier : `cargo test -p atelier-docx --test table_des_matieres`, `docx_toc.test.mts`,
`docx_taquets.spec.ts` et `docx_matieres.spec.ts` (Chromium et WebKit).

## 44. Une page couchée est une section, et les feuilles n'ont plus la même taille (2026-12-24)

`sections.rs` pose et retire les sauts ; `header_tabs.rs` étire l'en-tête ; `docx_page.ts`
compte les pages et tient le menu « Page » ; `docx_studio.ts` place les feuilles.

**Dans le fichier**
- Un saut de section vit dans le DERNIER paragraphe de la section qu'il finit. Un geste qui
  retire ce paragraphe, le joint au suivant ou le remplace doit garder le saut (`has_section`).
- Quand la page finit par un tableau, ce paragraphe est à nous : vide, haut d'un point (`THIN`).
  Dès qu'on y écrit, `wake` lui rend une allure ordinaire. L'écran attend cette réponse
  (`fillThin`) : un geste neuf qui écrit au curseur doit y penser aussi (`thin`).
- Nos sauts portent `w:rsidSect="00A7E11E"`. Eux seuls s'en vont d'eux-mêmes, quand les deux
  côtés redeviennent pareils (`rejoin`) ou quand ce qu'ils couchaient est parti (`tidy`).
- Un geste neuf qui retire du contenu s'ajoute à `Op::takes_away`, sinon la page vide reste.
- Les taquets d'un en-tête sont comptés pour la page debout. Coucher une page les remplace par
  des tabulations de position (`w:ptab`), que Word mesure sur chaque page.

**À l'écran**
- Plus rien ne vaut pour « la page » : largeur, marges et hauteur se demandent par paragraphe
  (`pageFor`), par morceau (`pageOf`) ou par feuille (`leafAt`). `model.page` ne décrit que la
  DERNIÈRE section.
- `#paper` a la largeur de la plus grande feuille : « Largeur de page » suit celle-là.
- Un morceau de texte (`Chunk`) ne tient qu'une section, sinon ses lignes se replieraient à la
  mauvaise largeur.
- Un ajout au bout d'une section est à elle, sauf à son tout début (`edge` dans `withParas`).
- Le numéro d'une feuille n'est pas son rang (`folios`) : une section peut recompter, écrire en
  chiffres romains ou commencer sur une page impaire.

**Les numéros de ligne**
- Ils sont un réglage de section (`w:lnNumType`), écrit dans toutes à la fois, quelle que soit
  la portée du menu : en numéroter une partie demanderait un saut, donc une page neuve.
- Sans `w:countBy`, ou à 0, Word n'en montre aucun, quoi que dise le reste de l'élément.
- Ni les lignes d'un tableau, ni le paragraphe qui porte notre saut n'en ont un.
- `decorate` pose le numéro sur la ligne de base de sa ligne, d'un autre corps ou pas. Cette
  place se MESURE au corps même (`seatOf`, docx_spacing.ts). Elle ne se calcule pas : chaque
  navigateur arrondit une police à sa façon, et autrement selon l'écran. Le calcul, juste ici
  dans deux moteurs, tombait un pixel à côté dans le WebKit du Mac et sur un écran Retina.

Pour vérifier : `cargo test -p atelier-docx --test sections`, `docx_page.test.mts`,
`docx_pages.test.mts`, `docx_paysage.spec.ts` et `docx_lignes.spec.ts` (Chromium et WebKit).

## 45. Un essai se dessine sans s'écrire, et le pinceau lit la sélection juste après la souris (2026-12-24)

`style_edit.rs` change un style (`style_set`) ou lui donne l'allure d'un paragraphe
(`style_adopt`) ; `docx_studio.ts` tient la fenêtre « Modifier », l'essai et le pinceau.

**Dans le fichier**
- Changer un style n'est pas suivi, comme dans Word : ⌘Z le défait, ✕ ne le refuse pas.
- Un style n'écrit que ce qui le distingue de ses parents, et dit « non » (`w:b w:val="0"`)
  quand un parent dit oui. Ce qu'on a réglé à la main sur un paragraphe reste plus fort que lui.
- « Prend l'allure d'ici » retire au paragraphe ce que son style dit désormais : sans cela, un
  changement de plus dans la fenêtre passerait à côté de lui.
- « Normal » peut manquer dans `styles.xml` : le premier changement l'y écrit.

**L'essai (`trial`)**
- `POST /docx/op` avec `dry` : le moteur joue la retouche sur une copie et rend ce qu'elle
  donnerait. Rien n'est écrit, ni Annuler, ni versions, ni marque.
- `serverModel` ne bouge pas : l'essai se calcule toujours depuis le vrai document (`real()`).
  Un geste neuf qui compare la page au fichier doit partir de `real()`, pas de `model`.
- Fermer la fenêtre, quelle que soit la sortie, passe par `hidePop`, qui rend la page (`dropTrial`).
- Une seule demande à la fois, la dernière l'emporte ; une réponse en retard se jette.
- Un menu ouvert depuis la fenêtre est hors d'elle : cliquer dedans ne doit pas la fermer.

**Le pinceau**
- Un clic ne pose le curseur qu'une fois le bouton relâché : lire la sélection dans
  `pointerup` donne celle d'avant. On la lit dans une tâche neuve, ou au geste suivant s'il
  arrive plus vite (`endStroke`), sinon un passage se perd.
- L'allure posée remplace l'ancienne (`plain`), et n'écrit que ce que le paragraphe ne donne pas.
- Le paragraphe suit si l'on a pris un simple curseur, un paragraphe entier ou plusieurs.

Pour vérifier : `cargo test -p atelier-docx --test styles --test seance_en_memoire` et
`docx_styles.spec.ts` (Chromium et WebKit). Un essai qui compte les écritures ignore les
demandes `dry` (`Desk.sent`).

## 46. Une figure du Word part au chat en image, s'annote, et n'a pas de bulle (2026-12-25)

« Joindre au chat » (capsule de la figure, son menu, clic droit, même dans l'Original) :
`figJoin` dans `docx_studio.ts`, `shown` dans `docx_pictures.ts`.

- Une figure d'un .docx n'a pas de fichier à elle. La page envoie donc l'image
  (`atelier-add-to-chat`, champ `image`, une adresse `data:`), et l'app la range comme un
  collage (`usePastedImages`) : l'agent la voit sans rien demander. Un chemin de .docx avec une
  vignette (`previewUrl`) ne lui montrerait rien.
- La page affiche les graphiques d'Excel et les EMF en SVG, qu'un agent ne lit pas : ils
  partent en PNG, dessinés sur du blanc (l'encre noire sur du transparent ne se voit pas).
- `text` dit où est la figure (`paragraph`, `image`, les noms d'`atelier_docx`). La pièce le
  garde dans `word`, à part du texte qui part : c'est lui que l'app rend à la page
  (`atelier-chat-pending`) pour que le numéro reste au coin de la figure tant qu'elle attend.
- « Figure 2.4 » n'est pas un fichier « .4 » : `citeLabel` couperait son nom.
- Pas de `title` sur une figure. Dans la page (`contenteditable`), la bulle maison se tait et
  le `title` reste natif : il s'ouvre par-dessus tout, menu compris, et WebKit ne le ferme
  pas. Le texte de remplacement est dans `img.alt` et dans « Texte de remplacement… ».

**L'annoter** (`figNote`, `figSend`) : la boîte de note des passages, sur une sélection d'un
seul caractère, U+FFFC, celui de l'image (`figOf`). ✓ ou ⌘Entrée la garde en commentaire Word,
la bulle ou Entrée joint la figure et la note au chat.

- Une figure ne prend jamais la teinte d'une note (`tints`) : `::highlight` se peint par-dessus
  l'image dans Chromium et en fausse les couleurs. Elle a un contour (`ringFigs`, `.cmt`,
  `.noting`).
- Rien ne couvre l'image : la boîte se pose au-dessus, à la place de la barre, et la fiche
  au-dessus de la barre ou sous la légende (`placePop`).
- Son « passage » est « ￼ » : partout où l'on cite des mots, `about` met son nom.
- Un double clic sur « Annoter » ouvre la boîte sous la main : le second clic y est ignoré.
- Côté app, la note est `notes: [{n: 0}]` : 0 veut dire la figure entière, donc sans pastille
  numérotée. Une figure annotée remplace la même, jointe sans note.

Pour vérifier : `docx_legendes.spec.ts` et `docx_images.spec.ts` (Chromium et WebKit),
`src/App.images.test.tsx`, `src/components/chat/FigureAnnotationCard.test.tsx`.

## 47. Les légendes ont une seule allure, et une liste peut les lire dans un champ caché (2026-12-29)

`caption_style.rs` tient l'allure commune (`caption_style`), `hidden.rs` les entrées `TC`,
`crossref.rs` les renvois ; `docx_studio.ts` montre « Style des légendes… » (`askCaptions`).

**L'allure**
- Une légende neuve ne copie PAS sa voisine : elle prend l'allure choisie pour le document, celle
  de Word sans choix (« Figure 2.1 : texte », petit italique). Décision de Thierry, 2026-12-29.
- Le choix vit dans le fichier (`w:docVars`, `AtelierLegendes`, dans `settings.xml`), avec le
  gabarit d'avant : c'est lui qui permet d'y revenir.
- Rien de tout cela n'est suivi, comme un style changé dans Word : ⌘Z le défait, ✕ ne le
  refuse pas. La fenêtre et le bandeau n'écrivent qu'un geste, quel que soit le nombre de légendes.
- La ponctuation suit la langue du document : « Figure 1 : » en français, « Figure 1: » en anglais.
- « Tout uniformiser » n'est offert qu'après une légende posée, si d'autres ont une autre allure.

**La liste des figures d'un gabarit de thèse**
- Elle peut se bâtir sur des champs `TC` cachés (`TOC \f F`) et non sur les numéros (`TOC \c`).
  Sans son entrée, une figure y manque même après F9. Une légende neuve prend donc une entrée
  comme celles de ses voisines, et son titre suit le texte tant qu'il en est le début.
- Une entrée répète le numéro : tout ce qui recompte (`recount.rs`) doit la recompter aussi.
- Uniformiser n'ajoute pas les entrées qui manquaient déjà.

**Les renvois à la page et « ci-dessus »**
- « ci-dessus » est un `REF \p` : le moteur sait l'ordre du texte, et l'écrit seul.
- « page 1 » est un `PAGEREF` : le moteur ignore les pages, l'écran les lui dit comme pour une
  table des matières (`toc_pages`, §43), donc jamais à l'ouverture. Seuls les nôtres suivent
  (signet `_Ref` et `\* MERGEFORMAT`) ; un `PAGEREF` reçu de Word attend son F9.

Pour vérifier : `cargo test -p atelier-docx --test style_des_legendes --test entrees_cachees
--test renvoyer`, `docx_captions.test.mts` et `docx_legendes.spec.ts` (Chromium).

## pdf.js ≥ 4 et le WebKit système (vécu 2026-09-06)
- **`getTextContent()` de pdf.js 6 itère un `ReadableStream` avec `for await`** ; le WebKit livré avec macOS (Safari/WKWebView `Version/26.6`) n'a pas `ReadableStream.prototype[Symbol.asyncIterator]` → `TypeError` avalé par le pipeline, **aucune couche texte, aucune sélection dans l'app**, alors que Playwright WebKit (trunk) passe. La variante `legacy` de pdf.js a le même `for await`. Correctif : `gallery/assets/pdfjs_compat.js` (polyfill `values()`/`[Symbol.asyncIterator]`) chargé AVANT le shim module dans `pdf_viewer.html` et `latex_studio.html` (contrat : `pdfjs_compat.test.mjs`). Toute nouvelle page qui charge pdf.js doit l'inclure. Leçon : un test WebKit Playwright ne prouve pas le WebKit système — bissecter avec Safari (`open -a Safari`) et une page de diagnostic qui POSTe sur `/selinfo`.

## Mode lecture PDF (plan 078)
- Les offsets de sélection et d'ancrage se calculent sur `readingText(block)` — la jointure DÉ-CÉSURÉE des lignes, égale à `block.text` produit par `join_lines` en Rust — via `lineOffsets(block)`, jamais sur une jointure naïve par espaces : le DOM affiche `readingText`. Changer la règle d'un côté sans l'autre décale tous les surlignages ; le test de parité `readingText(b) === b.text` la verrouille.
- Un trait d'union absorbé reste PEINT sur la page : la ligne a une longueur affichée (sans le `-`) et une longueur peinte (avec). `selectionToAnnotation` interpole les x sur la longueur peinte, sinon le rect s'arrête un caractère trop tôt.
- Le XML vient de `atelier-pdf xml` (PDFium, `rust/crates/atelier-pdf`), qui imite `pdftohtml -xml -zoom 1` : coordonnées ENTIÈRES, `top` identique pour les mots d'une même ligne de base, un `<text>` par morceau de ligne coupé au changement de police ou à un écart plus grand que la hauteur du texte. Les heuristiques du mode lecture ont été réglées sur ces valeurs : toucher à la découpe de `atelier-pdf` se vérifie sur `twocol.pdf` (test `reading_xml_matches_the_pdftohtml_fixture`).
- Ordre du flux = ordre de lecture sur les PDF LaTeX ; le regroupement retrie par colonne puis y. Un PDF où l'ordre est faux se corrige dans `group_blocks`, pas dans le JS.
- Repli poppler (outil absent) : `pdftohtml` doit être spawné avec `-zoom 1` et sans `-i` (zoom 1,5 par défaut fausse toutes les bbox ; `-i` supprime les `<image>`).
- Le cache `/reflow` est invalidé par `REFLOW_VERSION` : l'incrémenter à tout changement d'heuristique, sinon les anciens JSON restent servis.
- Cmd+/− en mode lecture changent la taille du texte (écouteur en capture) ; en vue pages ils zooment.
- Ordre de lecture : une ligne qui TRAVERSE la gouttière est colonne 0, et tout ce qui flotte au-dessus du haut réel de la colonne 1 (`col1_top` = plus petit `top` parmi ses lignes alignées sur son bord gauche modal) aussi. C'est ce qui met titre et auteurs avant le corps ; une manchette dont les auteurs sont alignés sur le bord gauche de la colonne 1 resterait mal ordonnée.
- Titres de section : repérés par la TAILLE (> 1,15 × corps) ou par la GRAISSE à la taille du corps. La liste de familles grasses (`BOLD`, `-B`, `CMBX`, `HEAVY`, `SEMIBOLD`, `MEDI`) est empirique — un article dont la graisse porte un autre nom ne rendra aucun titre ; c'est le premier endroit à regarder si le mode lecture affiche un mur de paragraphes.
- Fragments orphelins supprimés : bloc de ≤ 3 caractères, plus petit que le corps et large de moins de 25 pt (indices, marqueurs d'affiliation), et fragment de math EN LIGNE de moins de 25 pt (sans quoi il devenait une découpe bitmap de 5 pt de large). Une équation isolée, elle, reste `math`.
- Limites assumées : les cellules d'un TABLEAU non détecté restent des paragraphes d'un ou deux mots (84 sur un article Copernicus de 19 pages) ; `area` et `note` ne sont ni créables ni affichées dans la colonne (elles n'ont qu'une géométrie de page) ; `#readBtn` n'est PAS désactivé quand la lecture du PDF échoue (outil `atelier-pdf` ou PDFium absent) — le bouton reste cliquable et la colonne affiche l'erreur 502.
- La recherche en mode lecture a le BLOC pour granularité (la colonne n'a pas de spans de mots comme la couche texte des pages) : le compteur « n/m » compte des blocs, pas des occurrences, et le repère est un filet en marge — pas un aplat sur tout le paragraphe.
- Une sélection à cheval sur deux pages garde la citation complète mais ses rects ne couvrent que la première page.

## Lecteur PDF : passage cité, page laissée, surlignages de Zotero (2026-12-25)
- **Deux ordres de texte par page.** `pageIndex(n)` suit l'ordre du FICHIER, `textLayer._passageIndex` l'ordre de LECTURE (colonnes), et n'existe que page affichée. Les indices de l'un ne valent rien dans l'autre : `locate(index)` se relit toujours sur les spans du même ordre (`_order`, ou les enfants directs de la couche texte).
- **Une phrase entière passe avant une phrase coupée.** Un « The » qui finit une page suffisait à lire la phrase comme à cheval sur deux pages, amputée de son premier mot : `findPassage` cherche d'abord dans chacune des deux pages.
- **Un onglet d'article inactif est en `display:none`** : toutes les pages ont `offsetTop` et `offsetHeight` à 0. Y lire la position donnerait la dernière page, y rétablir la page laissée ne ferait rien : les deux attendent une mise en page visible (`wrap.offsetHeight`).
- **Un serveur muet n'est pas une position.** Le lecteur s'ouvre alors page 1, mais n'enregistre rien avant un vrai déplacement, sinon la page laissée serait perdue.
- **pdf.js 6 n'a plus `convertToViewportRectangle`** : passer des points PDF à la page affichée se fait par `viewport.transform` (rotation comprise).
- **La date d'un fichier relu n'avance qu'après une lecture réussie** (`annotStoreStamp`) : avancée avant, un surlignage posé par Claude pendant une seconde de panne ne s'affichait jamais.
- `ZOTERO_ANNOTS` reste hors de `PDF_ANNOTS` : tout ce qui enregistre, exporte ou compte lit `PDF_ANNOTS`.

Pour vérifier : `pdf_passage.test.mts`, `pdf_tools.test.mts`, `pdf_annotations.test.mts` et `pdf_zotero.spec.ts`.

## Lecteur PDF : les pages restent en place (2026-12-25)
- **Un geste ne vide jamais `#pages`.** Zoom, fenêtre et volet passent par `gesture()` : vraie taille à toutes les pages tout de suite (l'ancienne image s'étire avec elles), repeinte à part, puis échange, l'écran d'abord. `renderAll` ne sert qu'à poser un document. Ce qu'une page porte (couche texte, marques, liens, tout enfant de `.pg`) survit au zoom et n'est refait qu'à `pdf-page-text-ready`.
- **La couche texte garde sa propre échelle** (`TEXT_SCALE`, mise à la taille de la page par `transform`) : `dataset.l/t/r` et `offsetTop` d'un morceau sont dans CETTE échelle, pas en pixels de l'écran. Diviser par la largeur de la couche, ou passer par `getBoundingClientRect`.
- **Le point tenu se garde pendant tout le geste** (`hold`) : relu à chaque cran, il dérive des arrondis de `scrollTop`. L'ancrage du navigateur (`overflow-anchor`) est coupé, il corrigerait une seconde fois.
- **La molette ne s'écoute que par `hearWheel`.** Dans un cadre dont la racine porte `overscroll-behavior` (la nôtre, contre le rebond qui décollait la barre), WebKit perd toute molette qui passe par la page (bogue 281300, corrigé en mai 2026 seulement : les Mac et les Linux d'avant l'ont). Sous Linux, un écouteur `wheel` y suffit, même passif ; sur le Mac, un écouteur non passif. `hearWheel` n'écoute que le temps qu'il faut, et la racine se passe de la règle pendant ce temps (`data-wheel`).
- **Le Mac ne remarque pas qu'une page cesse d'écouter la molette.** WebKit y tient une carte des endroits qui la retiennent, et ne la refait que s'il reste un écouteur (`RenderLayerBacking::maintainsEventRegion`) : ⌘ relâché, elle passait par la page pour toujours, et le lecteur ne défilait plus. `hearWheel` met donc un écouteur passif à la place du dernier (`wheelRests`) et ne rend la règle qu'après 300 ms de silence et deux images : un geste du pavé tactile garde jusqu'au bout le chemin pris à son début. WebKitGTK n'a pas cette carte : seul l'essai du Mac de la CI le voit, dans un cadre.
- Une peinture abandonnée garde sa file jusqu'à ce que pdf.js rende la main : `requestPage` redemande la page si elle est encore voulue, ou si l'échelle a changé entre-temps.
- Playwright « ramène à l'écran » un bouton de la barre collante en faisant défiler la page : cliquer à la souris, à sa place, quand l'essai regarde le défilement.

Pour vérifier : `pdf_zoom.test.mts`, `pdf_zoom.spec.ts`, `pdf_performance.spec.ts`.

## Lecteur PDF : choisir du texte (2026-12-25)
- **L'ordre de lecture vient de `pdf_text.ts`**, qui coupe la page par régions : une gouttière ne vaut que pour la bande qu'elle sépare. Une gouttière unique par page mêlait le résumé pleine largeur aux deux colonnes du dessous, et un tableau à la colonne voisine. `tl._order` et `tl._text` ont les mêmes rangs.
- **Rien n'est mesuré dans la page pendant qu'on glisse** : les rectangles viennent de `dataset` et de `measureText`. Un `getClientRects` par morceau coûtait jusqu'à 70 ms par mouvement sur une page de références.
- `pointerdown` a toujours `detail` à 0 : c'est `mousedown`, juste après, qui dit double ou triple clic, à la cadence réglée dans le système. Ne pas annuler `pointerdown` : `mousedown` ne viendrait plus, et les menus ne se fermeraient pas d'un clic dans la page.
- **Un passage à cheval est une annotation** : `page`, `rects`, et `nextPageRects` pour la page d'après, comme dans Zotero. Tout ce qui dessine passe par `rectsOn(a, n)`, tout ce qui redessine une annotation par `redrawAnnot(a)`, tout ce qui l'écrit par `pageRef(a)` (« p. 3-4 »). La pastille reste sur la première page. L'iPhone montre la première page seulement, et ne réécrit pas l'annotation.
- **La souris se capture au premier vrai mouvement (4 px), jamais à l'appui** : un `setPointerCapture` dans `pointerdown` envoie le clic à la couche texte, et le lien ou la marque qu'on visait perd le sien.
- **`user-select` s'écrit deux fois.** WebKit ne connaît que `-webkit-user-select` : sans lui, la sélection du navigateur vivait sous la nôtre et « Copier » prenait la sienne, mots coupés et lignes collées.
- **Copier passe par l'événement `copy`** : WKWebView refuse d'écrire le presse-papiers hors du geste. `beforecopy` annulé rend « Copier » possible quand la sélection est la nôtre et non celle du navigateur. Du texte choisi dans le volet ou dans une boîte garde la copie du système. Rien de choisi : la touche est annulée, WebKit viderait le presse-papiers sous Linux.

Pour vérifier : `pdf_text.test.mts`, `pdf_selection.spec.ts`, `pdf_copy.spec.ts`.

## Lecteur PDF : annuler et refaire (2026-12-25)
- **Une étape naît dans `saveAnnots`**, de l'écart entre la liste et ce que `HISTORY` en connaissait (`pdf_undo.ts`). Rien à faire dans un nouveau geste : changer l'annotation, puis enregistrer. `saveAnnots(false)` pour ce qu'on ne doit pas pouvoir défaire (reprise des commentaires du PDF, réponse dans un fil : le store garde tous les messages, annotation consommée par l'app).
- **Tout ce qui remplace `PDF_ANNOTS` sans enregistrer appelle `HISTORY.seen`** (chargement, fusion), ou `annotsPutBack()` après un enregistrement refusé. Sinon la prochaine étape porterait le travail d'un autre.
- **Jamais une ancienne liste** : un champ n'est remis que si sa valeur est encore celle de l'étape, une annotation n'est retirée que si personne n'y a écrit. Une étape sans effet est sautée et oubliée. Le store est relu juste avant.
- **Une annotation remise sort de `KNOWN_IDS` et de `STORE_CANON`** : connue du lecteur et absente du store, la fusion la croirait retirée ailleurs.

Pour vérifier : `pdf_undo.test.mts`, `pdf_undo.spec.ts`.

## Lecteur PDF : des menus à leur place (2026-12-25)
- **Un menu de la barre passe par `dropUnder(menu, bouton)`** : tous naissaient au bord gauche de la barre, donc au même endroit. Hauteur bornée à la fenêtre : en étroit, « ⋯ » porte aussi les outils et dépassait l'écran.
- **La capsule dit de quel côté du passage elle est** (`data-side`, posé par `sel_pill.ts` et par les éditeurs) : ses volets s'ouvrent dessous, ou au-dessus quand elle est au-dessus du passage. `under` garde leur place : sans lui, une capsule juste au-dessus du pied rouvrait ses couleurs sur le passage.
- **Échap : `escapeCloses`**, en capture et avec `stopImmediatePropagation`. Sinon la même touche ferme le menu, efface le passage et pose l'outil. Le bouton cliqué rend le clavier : focalisé, il prendrait Espace au défilement. Ouvert au clavier, le menu le rend à son bouton.

Pour vérifier : `pdf_menus.spec.ts`.

## Lecteur PDF : liens, retour, recherche, références et plan (2026-12-25)
- **Les cadres d'un mot se calculent dans la police du PDF.** `getTextContent` ne donne qu'une largeur par morceau : placer les lettres avec une police de remplacement décale de 1 à 3 points. La police embarquée est utilisable dans un canvas sous `item.fontName`, mais seulement une fois la page peinte : ne jamais garder un cadre calculé avant (`pdf_page.ts`, `share`).
- **Une destination ne tombe pas sur sa ligne.** Elle est 5 à 16 points au-dessus, souvent sur la fin de l'entrée d'avant ; `FitH` ne dit pas la colonne, et les PDF de PLOS ont des hauteurs fausses. Pour une référence, passer par `startsOf` (`pdf_refs.ts`) : marge, ordre des numéros, puis numéro imprimé.
- **Un nom de destination ne suffit pas** à reconnaître une référence : `Lpone….ref012` ramène de l'entrée au texte. Il faut aussi l'allure d'une entrée ou un titre « References » au-dessus.
- **La fiche ne montre un article que s'il est sûr** (`atelier-zotero/src/reference.rs`) : DOI, sinon titre entier, premier auteur et année. Assouplir une de ces règles montre un jour le mauvais article.
- **Rien ne se pose dans `.textLayer`** : son `transform` lui donne une échelle et son propre empilement. Un lien y passe sous les surlignages, un filet y épaissit avec le zoom. D'où `.pdf-links` et `.find-marks`, enfants de `.pg`, retirés avec le texte quand la page s'éloigne (`tend`).
- **Un bouton de `.doc-foot` ignore `hidden`** (`display:inline-flex`) : écrire la règle `[hidden]` (voir § 13).

Pour vérifier : `pdf_page`, `pdf_links`, `pdf_nav`, `pdf_find`, `pdf_refs` et `pdf_outline` (`.test.mts`), et `pdf_{links,back,find,reference,outline}.spec.ts`.

## Word et lecteur PDF : une référence mène à la phrase citée (2026-12-29)
- **Le chemin** : `docx_references.ts` souligne et ouvre ; `POST /docx/references` relie le texte à la liste de références puis à Zotero ; l'app ouvre l'article (`atelier-zotero-item` avec `cited`), demande la phrase (`zoteroPhrase`) et mène le lecteur (`atelier-pdf-passage` avec `sentence`). Au survol, rien ne part à l'agent : la phrase ne se cherche qu'au clic.
- **Une référence se relie par la liste du document**, pas par les noms : les mêmes auteurs et la même année désignent souvent deux articles. Sans entrée unique, rien n'est proposé.
- **L'agent rend un numéro, jamais une phrase** : le texte montré vient de l'article. Au moindre doute il rend 0 et le pied dit « Aucune phrase claire » ; un passage voisin aurait l'air juste. Une panne n'est pas gardée, une phrase trouvée l'est (`zotero-phrases.json`).
- **Un compte refuse des modèles que la liste d'Atelier propose** (« The 'gpt-5.6-sol' model is not supported when using Codex with a ChatGPT account »). Le modèle se choisit dans Réglages › Atelier (`phraseAssist`, Sonnet 5.6 au départ). En panne, l'autre agent répond, Codex avec le modèle du compte (aucun n'est demandé) ; si personne ne répond, la raison est au survol du pied. Les réponses de Codex se relisent dans `~/.codex/sessions`.
- **Une lecture ratée n'est pas « aucune référence »** : `/docx/references` se redemande au bout d'une seconde. Gardée comme une réponse, elle privait le paragraphe de fiche pendant 15 s.
- **Des polices de PDF ne disent pas leurs lettres** : PDFium rend alors des signes, sans erreur. `lisible` (`library.rs`) passe au texte que Zotero en garde ; il n'a pas de pages, `page` est nul et le lecteur cherche dans tout le PDF.
- **Une cible peut arriver avant les pages** : `goToLinkedPassage` la garde jusqu'à `pdf-document-changed`. Elle se perdait.
- **La phrase arrive plus tard que le clic.** L'onglet ne bouge que s'il attend encore cette référence (`cited`, le même objet), et ce qui a été choisi dans l'article entre-temps reste choisi.

Pour vérifier : `docx_references.spec.ts`, `pdf_zotero.spec.ts`, `BiblioSurface.test.tsx`, `cargo test -p atelier-zotero`, `library::phrase` (atelier-kb), `zotero_phrase` (atelier-runtime).

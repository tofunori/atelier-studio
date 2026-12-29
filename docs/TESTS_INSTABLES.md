# Registre des tests instables

Un test qui échoue puis passe sans changement de code n'est jamais « juste un
flaky » : soit il garde un invariant que le code viole par moments, soit il
dépend d'une horloge ou d'un ordre que rien ne garantit. Les deux cas se
corrigent. Ce registre recense chaque instabilité observée en CI, avec ce
qu'on sait de sa cause, pour que le rouge reste un signal.

Règles :

- Un échec intermittent s'inscrit ici **le jour où il est vu** : test, run,
  symptôme exact, cause supposée.
- On ne relance pas un run rouge pour fusionner par-dessus sans qu'une entrée
  existe (ou soit mise à jour) ici.
- Pas de `retries` globaux dans Playwright, pas de `#[ignore]`, pas de
  `test.skip` : ils cacheraient précisément la régression qu'on veut voir.
  Une quarantaine éventuelle est explicite, datée, et inscrite ici.
- Preuve de correction : rejouer le test sous charge (`--repeat-each` avec
  plusieurs workers pour Playwright, une boucle d'au moins 30 passages en
  parallèle avec des processus CPU pour Rust) **avant et après** le correctif,
  et citer les deux décomptes.

Statuts : `ouvert` (cause inconnue), `cause identifiée` (pas encore corrigé ou
pas vérifiable ici), `corrigé` (preuve avant / après citée).

Chaque entrée non corrigée porte un **propriétaire** et une **échéance**. Ceux
inscrits le 2026-10-19 sont des propositions de l'audit de maturité, à
confirmer par Thierry ; une échéance dépassée se traite comme un rouge.

## Entrées

### `gallery/tests/e2e/diff.spec.ts` — « two open pages converge through one 409 retry without losing either intervention »

- **Vu** : runs 230 (main, 2026-09-30), 233 (PR #45), 275 (main d754592), 283
  (PR #60, 2026-10-18).
- **Symptôme** : `Expected revision: 2, Received revision: 3` avec count 2 et
  distinctIds 2 ; au run 233, **une seule intervention** côté serveur (perte
  réelle).
- **Cause** (un défaut serveur qui explique la perte, un défaut client vu en
  unitaire, plus une attente trop stricte) :
  1. Serveur (`rust/crates/atelier-gallery/src/git.rs`) : `POST /versions`
     lisait la révision, vérifiait puis écrivait sans verrou, sur un runtime
     multi-thread. Deux POST simultanés à la même révision étaient acquittés
     tous les deux et le second écrasait le premier. Le nom de fichier
     temporaire (pid + millisecondes) était en outre partagé entre deux
     écritures de la même milliseconde. C'est ce défaut qui produit la perte
     en E2E : avec le serveur de main et le client de la branche, le test
     « racing » perd une intervention (mesure ci-dessous) ; avec le serveur
     de la branche et le client de main, il n'en perd aucune. La perte du
     run 233 s'explique par lui.
  2. Client (`gallery/src/browser/diff_versions.ts`) : une vue qui enregistre
     avant la fin de son premier `restoreVersions` voyait son intervention
     effacée par `replaceWithV2`, qui rechargeait le journal d'une **autre**
     vue laissé dans le `localStorage` partagé de l'origine ; elle n'envoyait
     ensuite qu'un `set-current`. Défaut prouvé par le test unitaire B16b
     (`gallery/tests/unit/diff_suite.mts`), qui échoue avec le client de main ;
     aucun lien établi avec un run CI, et l'E2E ne le fait pas apparaître.
  3. Test : la révision 3 est **légitime** quand la vue A écrit sa baseline
     (init) avant les deux ⌘S. Le test 409 attend désormais cette baseline,
     puis vérifie révision 3, 3 acquittements et 1 seul 409. Ainsi
     restructuré, il ne met plus la course en jeu : il passe aussi avec le
     code de main et ne prouve rien sur le correctif. C'est le test
     « saves racing the first restore of a second page keep both
     interventions » qui la met en jeu.
- **Statut** : corrigé le 2026-10-18 (branche `claude/maturite-3-ci`).
- **Mesures** (Chromium Linux des agents, sous charge) :
  - Ancien test 409, code de main (9bcdc0e), `--repeat-each=12 --workers=3`,
    rejoué le 2026-10-19 : 12 échecs sur 12, dont 11 « revision 3 au lieu
    de 2 » (l'attente illégitime) et 1 avec count 1 et distinctIds 1 (perte
    réelle). Un premier décompte du 2026-10-18, cité dans le message du
    commit b7ad92a, donnait 2 cas avec count 1 ; il n'a pas été rejoué.
  - Test « racing », `--repeat-each=20 --workers=4`, deux séries de 20 par
    combinaison, le 2026-10-19 (`ATELIER_GALLERY_SERVER_BIN` pour le serveur,
    `gallery/assets/diff_versions.js` échangé pour le client) :
    serveur et client de main : 1 puis 2 échecs sur 20 (count 1,
    distinctIds 1) ; serveur de main et client de la branche : 3 puis 2
    échecs ; serveur de la branche et client de main : 0 et 0 ; serveur et
    client de la branche : 0 et 0. L'E2E ne détecte la course qu'environ
    une fois sur dix : la preuve déterministe est le test Rust.
  - `des_post_versions_concurrents_ne_perdent_aucune_intervention`
    (`rust/crates/atelier-gallery/tests/http_smoke.rs`, 8 écrivains, 4 tours),
    rejoué le 2026-10-19 : avec le `git.rs` de main, 3 échecs sur 3 ; avec
    celui de la branche, 3 passages sur 3.
  - `diff_suite.mts` avec le `diff_versions.js` de main, le 2026-10-19 :
    échecs de B16b (« push avant le premier restore survit au journal d'une
    autre vue »), de B17b (« deux 409 de suite ») et de « 409 sans fin »,
    puis « diff suite: ÉCHEC après 291 tests verts » ; avec celui de la
    branche, « diff suite: ok (294 tests) ».

### `rust/crates/atelier-runtime/src/server_socket_tests.rs` — `slow_knowledge_read_and_terminal_open_do_not_block_stop`

- **Vu** : runs 161, 246 (main), 38068219143, 39159420692.
- **Symptôme** : `left: "input" right: "open"` (ligne 417 de l'ancienne
  version).
- **Cause** : le test supposait un ordre fixe des **réponses**, alors que le
  socket libère la réservation avant que la réponse soit relayée par des
  tâches indépendantes : seul l'ordre d'**exécution** par voie est garanti
  (FIFO). Il dépendait aussi d'un `testDelay` de 100 ms pour « tenir » la
  requête lente.
- **Statut** : corrigé le 2026-10-18. La requête lente est retenue par une
  barrière (`testGate`, sémaphore à 0 permit) libérée par le test lui-même,
  les réponses concurrentes sont comparées comme un ensemble et l'ordre
  d'exécution est vérifié par un journal des sondes.
- **Mesures** (binaire de test lancé seul, 3 instances en parallèle par tour,
  avec des boucles CPU, le 2026-10-19) : version de main, avec 2 boucles,
  36 passages sur 36 ; avec 4 boucles, 2 échecs sur 60 (`left: "input"
  right: "open"`). Version de la branche, avec 4 boucles : 60 sur 60. Le
  décompte « 8 échecs sur 36 » du 2026-10-18 (message du commit 0818527)
  n'a pas été reproduit à cette charge.

### `rust/crates/atelier-runtime/src/server_socket_tests.rs` — `stop_does_not_cancel_a_send_received_after_it`

- **Vu** : rejoué en local sous charge (même famille que le précédent).
- **Symptôme** : `left: "new" right: "stop"` (ligne 432 de l'ancienne version).
- **Cause** : la même (ordre des réponses supposé, délai d'horloge).
- **Statut** : corrigé le 2026-10-18.
- **Mesures** (mêmes conditions, le 2026-10-19) : version de main, avec
  2 boucles CPU, 5 échecs sur 36 (`left: String("new") right: "stop"`).
  Version de la branche, avec 4 boucles : 60 sur 60.

### `gallery/tests/e2e/standalone_editors.spec.ts:39` — tableau blanc (projet `webkit-standalone-editors`)

- **Vu** : run 284 (main 423caaf, 2026-10-18), alors que la PR #41 était verte.
- **Symptôme** : `pageerror` « Fetch API cannot load …/board/poll due to
  access control checks » juste après `page.reload()` (ligne 55).
- **Cause identifiée, non vérifiée** : le tableau blanc interroge
  `/board/poll` toutes les secondes (`gallery/whiteboard-src/src/App.tsx`).
  Un poll en vol au moment du `reload` est annulé ; WebKit consigne cette
  annulation comme une erreur console de source JavaScript, et Playwright
  WebKit convertit toute erreur console de cette source en `pageerror`, même
  si l'application intercepte bien le rejet (`.catch(console.warn)`). Le
  produit n'est pas en faute ; le test échoue quand le reload tombe pendant
  une requête.
- **Statut** : cause identifiée. WebKit n'est pas disponible sur les machines
  Linux des agents : aucun correctif n'est proposé tant qu'il ne peut pas être
  rejoué. Piste : arrêter le poll sur `pagehide` dans `App.tsx` (puis
  reconstruire `gallery/assets/whiteboard/`), ou attendre la fin du poll en
  cours avant `page.reload()` dans le test.
- Sous Chromium Linux (machines des agents), le même test échoue à chaque
  passage, avec le code de main comme avec celui de la branche (3 sur 3 le
  2026-10-19), sur des `pageerror` « The source image cannot be decoded » et
  « Failed to fetch » : symptôme distinct, propre à cet environnement, jamais
  vu en CI macOS.
- **Propriétaire** : Thierry (proposé). **Échéance** : 2026-11-01, à rejouer dans le job CI e2e (macOS).

### `gallery/tests/e2e/diff.spec.ts:348` — « latex: reload preserves the latest content after historical navigation »

- **Vu** : machine Linux des agents, Chromium, 2026-10-19 ; jamais signalé en
  CI macOS.
- **Symptôme** : après `page.reload()`, `#diffTag` reste actif et le compteur
  affiche `3/3` au lieu de `0` (ligne 377 ou 378).
- **Mesure** : sous charge (`--repeat-each=12 --workers=3`), 9 échecs sur 12
  avec le code de main (9bcdc0e) et 10 sur 12 sur `claude/maturite-3-ci` :
  le défaut précède les correctifs du 409. Une pause de 2 s avant le reload
  ne change rien (10 sur 12) : ce n'est pas une écriture en vol coupée par
  le rechargement.
- **Vu en CI macOS** : run 51357163242 (PR #305, projet `chromium`,
  2026-12-23), `#diffTag` encore actif.
- **Règle** : le journal des versions survit au rechargement
  (`docs/PIEGES_CONNUS.md` §1). `3/3` est donc la bonne réponse, et `0`
  l'attente fautive.
- **Cause** (l'essai) : il passait par deux hasards. Le journal part 400 ms
  après le dernier enregistrement : un rechargement plus rapide trouvait un
  serveur vide. Et l'éditeur restaure le journal un instant après son
  ouverture : l'essai lisait parfois l'état d'avant. Sous charge, les deux
  fenêtres se ferment et la vraie réponse apparaît.
- **Statut** : corrigé le 2026-12-23. L'essai attend que le serveur tienne les
  trois interventions, recharge, puis exige `3/3` et le dernier texte. Preuve,
  `--repeat-each=40 --workers=8` dans Chromium Linux : 17 échecs sur 40 avant,
  0 sur 40 après.
- **Reste à corriger dans le code** (constaté ici, hors de l'essai) : une page
  fermée moins de 400 ms après un enregistrement perd ces interventions dans
  l'historique. Le texte, lui, est bien sur le disque. Piste : envoyer
  l'écriture en attente sur `pagehide` dans `diff_versions.ts`.
- **Propriétaire** : Thierry (proposé). **Échéance** : 2027-01-31, pour ce
  reste seulement.

### `gallery/tests/e2e/pdf_toolbar.spec.ts:383` et `:477`

- **Vu** : `:477` au run 39149035918 (PR #56, chromium **et** webkit-reading) ;
  `:383` deux fois (confiance moyenne).
- **Symptôme** : `Received 80` au glisser d'une note ou d'un tampon PDF ; le
  test passe ensuite sur main sans changement dans `gallery/`.
- **Statut** : ouvert. Ce test garde le déplacement des annotations PDF : à
  traiter comme une régression possible, pas comme du bruit.
- **Propriétaire** : Thierry (proposé). **Échéance** : 2026-11-01.

### `gallery/tests/e2e/core.spec.ts:699`

- **Vu** : une fois dans les 100 derniers runs (audit du 2026-10-18).
- **Statut** : ouvert, cause non analysée.
- **Propriétaire** : Thierry (proposé). **Échéance** : 2026-11-15.

### `mobile-native` — `ChatTests.testWebQuoteSurvivesSelectionClearedWhileMenuDismisses`

- **Vu** : run 202 (job 109381033810), deux fois au total.
- **Statut** : ouvert. Swift ne compile pas sous Linux : à reproduire dans le
  job CI `mobile-native` ou sur le Mac.
- **Propriétaire** : Thierry (proposé). **Échéance** : 2026-11-15, job CI mobile-native ou Mac.

### `rust/crates/atelier-workspace/src/zotero.rs` — `add_pdfs_reports_zotero_off`

- **Vu** : run 164 (job 108731485458) ; run 51371051583 (PR #305, job `verify`),
  le 2026-12-23.
- **Symptôme** : « error sending request » reçu au lieu de « zotero-off ».
- **Cause** : l'essai. Pour simuler Zotero fermé, il ouvrait un port, le
  relâchait, puis s'y connectait. Un essai voisin, qui demande lui aussi un port
  libre, pouvait le recevoir entre les deux : la connexion réussissait, puis
  l'envoi échouait autrement. Aucun lien avec un vrai Zotero.
- **Statut** : corrigé le 2026-12-23. L'essai garde le port sans jamais écouter :
  la connexion est refusée et personne ne peut le prendre. Preuve, avec un voisin
  qui réclame ce port à chaque passage : 40 échecs sur 40 avant, la même erreur,
  0 sur 40 après ; puis 40 passages réussis sur 40.

### Vitest — `EnvironmentTeardownError`, dans tout fichier qui monte le chat

- **Vu** : `turnAnatomy.test.tsx`, run 39092563007 (job 117572201867, `verify`) ;
  `ComposerFastMode.test.tsx`, sur main 3f6fc0ed ; `ChatTimeline.review.test.tsx`,
  run 52355414288 (PR #343), le 2026-12-28.
- **Symptôme** : « Closing rpc while onUserConsoleLog was pending » ; tous les
  essais passent mais le processus sort en 1.
- **Cause** : `LegendList`, la liste du chat, redemande des images pendant 8
  images, même démontée, puis écrit un avertissement. Quand il tombe pendant la
  fermeture du fichier, vitest le compte comme une erreur.
- **Statut** : corrigé le 2026-12-28 dans `src/test/setup.ts` : un fichier attend
  ses dernières images avant de se fermer, 200 ms au plus. Les annuler ne va pas :
  Base UI en partage une seule pour toute l'app et reste bloqué. Preuve, avec 80
  fichiers qui se ferment autour de ce moment : avant, 13 à 15 avertissements par
  passage reçus après l'essai et une trentaine perdus ; après, 80 sur 80 reçus à
  temps, aucun en retard. L'erreur elle-même n'est pas sortie sous Linux.

### `gallery/tests/e2e/docx_studio.spec.ts` — « dans l'app, le bouton Commentaires élargit le panneau… » (projet `webkit-docx`)

- **Vu** : runs 51268274469 (PR #296) et 51294714787 (PR #293), le 2026-12-23.
- **Symptôme** : `.z-pct` lit « 84 % » au lieu de « 85 % », sans jamais bouger
  pendant les 5 s d'attente. WebKit seul : dans Chromium, Playwright cache les
  barres de défilement.
- **Cause** : un défaut de la page, pas du test. À l'ouverture, `openLane(true)`
  part d'un `setTimeout(0)` et la coupe des feuilles d'un
  `requestAnimationFrame` : l'ordre n'est pas garanti. Quand la demande passe la
  première, la page n'a pas encore sa hauteur, donc pas de barre de défilement ;
  la place demandée à l'app est trop courte de 6 px, et la page s'ouvre à 84 %.
  Ne touche que les documents d'une seule feuille.
- **Statut** : corrigé le 2026-12-23. `openLane` fait la coupe en attente
  (`flushLines`) avant de mesurer. Le test force maintenant l'ordre
  défavorable. Preuve, Chromium avec barres visibles : 6 échecs sur 6 avant,
  12 réussites sur 12 après.

### `gallery/tests/e2e/docx_studio.spec.ts` — « zoom au curseur et aux touches, retour à la largeur du panneau » (projet `webkit-docx`)

- **Vu** : run 51327918173 (PR #302), le 2026-12-23.
- **Symptôme** : le menu du zoom ne s'ouvre pas ; la rangée « Largeur de page »
  n'apparaît jamais.
- **Cause** : un défaut de la page, pas du test. Après un zoom, la page se pose
  160 ms plus tard et réécrivait « 100 % » dans le bouton. WebKit n'envoie pas
  le clic d'un bouton dont le texte est remplacé pendant l'appui, même par le
  même texte. « Signé… » et le compte des commentaires perdaient aussi des
  clics, après une frappe.
- **Statut** : corrigé le 2026-12-23. Le pied n'écrit que ce qui change (`say`).
  Preuve, vraie page dans WebKitGTK : 47 menus ouverts sur 60 avant, 60 sur 60
  après. Un test neuf réécrit le texte pendant l'appui : 5 échecs sur 5 avant,
  5 réussites sur 5 après.

### `gallery/tests/e2e/docx_studio.spec.ts` — « pendant que le panneau change de taille, la page s'étire sans se recouper » (projet `chromium`)

- **Vu** : run 51321397710 (main 32bf70c4), le 2026-12-23, et sur la PR #281.
- **Symptôme** : `during.stretching` vaut `false` au lieu de `true`.
- **Cause** : l'essai. La page n'apprend sa nouvelle largeur qu'à l'image
  suivante (`resize`) ; lue tout de suite, elle ne s'étire pas encore. Rien à
  corriger dans la page.
- **Statut** : corrigé le 2026-12-23. L'essai attend que la page s'étire. Preuve,
  Chromium, avec un seul changement de largeur au lieu de quatre : 25 échecs sur
  40 avant, 40 réussites sur 40 après.

### `gallery/tests/e2e/figure_compare.spec.ts` — « compare slider drags on the compositor only, without rebuilding the stage » (projet `webkit-compare`)

- **Vu** : runs 51132563071 et 51302760237 (PR #293), 51280740589 (PR #296),
  les 2026-12-22 et 23.
- **Symptôme** : après un clic au milieu, la moitié gauche montre la version B :
  `expect(near(colors[0], [188,223,235])).toBe(true)` reçoit `false`.
- **Cause** : un défaut de la page, pas du test. Début et Fin font glisser la
  poignée 140 ms. Un clic qui la touche en route gardait l'écart avec sa place
  d'arrivée, donc toute la course : la coupure restait au bout au lieu de venir
  au pointeur.
- **Statut** : corrigé le 2026-12-23 (trouvé dans la PR #296, repris dans la
  #293). L'écart n'est gardé que s'il tient dans la poignée, 12 px. Le test
  l'attrape maintenant pendant qu'elle glisse. Preuve, Chromium : 12 échecs sur
  12 avant, 12 réussites sur 12 après.

### `tests/visual/topbar-divider.spec.ts` — « document tabs shrink together, then overflow into a counter instead of being cut »

- **Vu** : run 51286249898 (PR #296), le 2026-12-23.
- **Symptôme** : un nom d'onglet reste coupé alors que la place suffit.
- **Cause** : un défaut de l'app, pas du test. Sans SF Pro (Linux, Mac de la
  CI), la police de l'interface est Inter. Quand elle arrive après la première
  mesure, la barre garde sa largeur mais pas les lettres, et rien ne remesurait
  les noms.
- **Statut** : corrigé le 2026-12-23 (trouvé dans la PR #296, repris dans la
  #293). `TopBarTabs` remesure quand `document.fonts.ready` se tient, redemandé
  à chaque `loading` : WebKit n'envoie jamais `loadingdone`. Un test neuf
  retient la police. Preuve, Chromium : 6 échecs sur 6 avant, 6 réussites sur 6
  après.

### `gallery/tests/e2e/latex_lezer.spec.ts` — « LaTeX Lezer : coloration par nœuds, pliage, plan par arbre »

- **Vu** : run 51311974029 (PR #293), le 2026-12-23, projet `chromium`.
- **Symptôme** : `colors.section` vaut `null` : la ligne `\section` est
  affichée, sans couleur.
- **Cause** : l'essai lisait les couleurs une seule fois, dès l'ouverture.
  CodeMirror se donne 20 ms pour lire le document (`Work.Apply`) ; au-delà, il
  affiche le texte et finit au repos, 100 ms plus tard. Sur une machine chargée
  la première lecture dépasse ce temps. Rien à corriger dans l'éditeur.
- **Statut** : corrigé le 2026-12-23. L'essai attend les couleurs. Preuve,
  Chromium avec une horloge qui épuise les 20 ms : 12 échecs sur 12 avant, la
  même erreur, et 12 réussites sur 12 après.

### `rust/crates/atelier-providers` — essais qui lancent un faux programme (`repli_run_un_tour_long_qui_parle_n_est_pas_coupe`)

- **Vu** : run 51350018315 (PR #303, job `linux`), le 2026-12-23.
- **Symptôme** : `spawn opencode: Text file busy (os error 26)`.
- **Cause** : l'essai. Il écrivait lui-même le script qu'il lance. Si un essai
  voisin lance un processus à cet instant, ce processus garde le fichier ouvert
  en écriture jusqu'à son `exec`, et Linux refuse d'exécuter le script.
- **Statut** : corrigé le 2026-12-23 dans cette caisse. `faux_programme::ecrire`
  fait écrire le script par un `sh` déjà terminé. Un essai neuf en lance 320 sur
  8 fils : il échoue avec l'ancienne écriture (6 fils sur 8), et passe 3 fois
  sur 3 avec la nouvelle. D'autres caisses écrivent encore leurs faux programmes
  à l'ancienne ; aucune n'a échoué ainsi à ce jour.

### `gallery/tests/e2e/docx_solidite.spec.ts` — « annuler ramène à l'écran le passage que l'annulation change »

- **Vu** : machine Linux des agents, Chromium, le 2026-12-23 ; jamais signalé en
  CI. Une fois sur 137 essais, puis 0 sur 100 en le rejouant.
- **Symptôme** : le passage tapé est encore à l'écran après le défilement.
- **Cause** : l'essai. Après une frappe, la page ramène le curseur à l'écran à
  l'image suivante ; l'essai défilait parfois avant elle. Rien à corriger dans
  la page.
- **Statut** : corrigé le 2026-12-23. L'essai attend cette image. Preuve,
  Chromium avec des images retardées de 400 ms : 10 échecs sur 12 avant, 12
  réussites sur 12 après.

### `gallery/tests/e2e/docx_studio.spec.ts` — « au zoom, seule la page change de taille, la marge de revue reste en place » (projet `webkit-docx`)

- **Vu** : run 51357163242 (PR #305, 2026-12-23).
- **Symptôme** : position de la marge attendue 1058, reçue 1064.
- **Cause** (l'essai) : dézoomée, la page tient entière et la barre de
  défilement (6 px sur le Mac) disparaît quand la page se pose, 160 ms après le
  geste. La marge reste à 24 px du bord utile ; c'est ce bord qui bouge. L'essai
  mesurait depuis la gauche de la fenêtre et réussissait quand il lisait avant.
- **Statut** : corrigé le 2026-12-23. L'essai mesure la largeur de la marge et
  son écart au bord utile, pendant le geste puis une fois la page posée. Preuve,
  Chromium avec barres de défilement visibles : 6 échecs sur 6 avant en lisant
  400 ms plus tard, 0 sur 20 après.

### `gallery/tests/e2e/docx_studio.spec.ts` — « ResizeObserver loop completed with undelivered notifications. » (projet `webkit-docx`)

- **Vu** : le 2026-12-23, sur trois essais différents : run 51336393471 (main
  9de167e, « en séance, les gestes reviennent en delta… »), runs 51376823258 (« ce
  qu'on tape pendant qu'un geste attend le serveur… ») et 51388970389 (« la frappe,
  Entrée et le retour arrière… ») de la PR #305.
- **Symptôme** : tous les gestes réussissent ; seul ce message reste dans la liste
  des erreurs.
- **Cause** (la page, dans WebKit) : la réponse du serveur est parfois traitée au
  milieu d'une mise en page, et le pied passe alors de « Enregistrement… » à
  « Enregistré ». Au run 51388970389, l'essai a nommé l'élément : `ftSave`, de 88,8
  à 69,4 px. Détail : `docs/PIEGES_CONNUS.md` §24.
- **Statut** : corrigé le 2026-12-23. `api()` traite chaque réponse dans une tâche
  neuve. Preuve, avec l'essai neuf qui rend chaque réponse au mauvais moment, dans
  Chromium : 6 échecs sur 6 avant, le même élément et les mêmes tailles, 0 sur 40
  après avec 8 workers. Pas rejoué sur macOS avant la CI.

### `gallery/tests/e2e/pdf_coding.spec.ts` — « ResizeObserver loop completed with undelivered notifications. » (projet `webkit-reading`)

- **Vu** : run 52344136005 (PR #344, qui ne touche que le Word), le 2026-12-28.
- **Symptôme** : tous les gestes réussissent ; seul ce message reste dans la liste
  des erreurs.
- **Cause** (la page, dans WebKit) : celle du Word, ci-dessus. Une fiche se ferme
  quand la réponse à son enregistrement arrive, et cette réponse est parfois
  traitée au milieu d'une mise en page. L'essai neuf a montré au passage une
  seconde source, certaine celle-là : ouvrir une note de plusieurs lignes.
- **Statut** : corrigé le 2026-12-28. Le lecteur traite chaque réponse dans une
  tâche neuve (`pdfLife.json`), et la boîte de note ne refait plus une hauteur déjà
  juste. Preuve, avec l'essai neuf qui rend chaque réponse au mauvais moment :
  dans WebKitGTK, le même message avant, aucun après ; dans Chromium, 6 échecs sur
  6 sans l'un ou l'autre correctif, 0 sur 20 avec les deux.

### `rust/crates/atelier-runtime/src/zotero_watch.rs` — `burst_of_wal_writes_publishes_one_zotero_changed`

- **Vu** : run 51381180829 (PR #307, commit 64be3bd, job `linux`, 2026-12-23).
- **Symptôme** : « no second zoteroChanged should follow within 400ms ».
- **Cause** (reproduite en suspendant l'essai 300 ms, comme une machine de CI qui
  s'arrête un instant ; la charge CPU seule ne montrait rien, 0 sur 376) : la pause
  coupe la rafale en deux, et deux publications sont alors justes. Et un défaut du
  guetteur : le relevé et l'échéance tombent au même instant, dans un ordre tiré au
  sort. Quand la publication passe d'abord, le relevé voit ensuite une écriture
  qu'elle couvrait déjà, et en demande une seconde.
- **Statut** : corrigé le 2026-12-23. Le guetteur refait son relevé juste avant de
  publier, et l'essai tourne en horloge virtuelle. Preuve, avec la même pause :
  48 échecs sur 120 avant, 0 sur 200 après. L'essai neuf d'une écriture juste avant
  la publication : 30 sur 30 sans le correctif, 0 sur 30 avec.

### `rust/crates/atelier-runtime/src/server_socket_tests.rs` — `synchronous_read_timeout_keeps_budget_until_os_work_finishes_across_reconnect`

- **Vu** : run 51429232834 (PR #308, job `linux`), le 2026-12-23.
- **Symptôme** : `left: String("error") right: "history"`.
- **Cause** : l'essai. Il donne 50 ms à chaque lecture pour montrer qu'une
  lecture bloquée rend la main. Ses deux lectures ordinaires (`listThreads` puis
  `getHistory`) ont le même délai, qu'une machine chargée peut dépasser.
- **Statut** : corrigé le 2026-12-23. L'essai redemande ces deux lectures tant
  que la réponse est `REQUEST_TIMEOUT`, dix secondes au plus.
- **Mesures** (binaire seul, 3 instances par tour) : jamais reproduit ici avec le
  délai de 50 ms, 162 passages sur 162 sous charge. Avec un délai de 2 ms et
  6 boucles CPU, ces deux lectures échouent 12 fois sur 42 avant, 0 sur 42 après ;
  les autres échecs (6 et 8) viennent de ce délai, qui expire avant que les huit
  lectures bloquées aient commencé. Essai livré, 8 boucles : 36 sur 36.

### `gallery/tests/e2e/latex_reading_rest.spec.ts` — « scrolling far into what has not taken shape yet never shows a sleeping block, nor a jump » (projet `webkit-pdf-refresh`)

- **Vu** : run 51429232834 (PR #308, e2e 1/2), le 2026-12-23.
- **Symptôme** : le bloc suivi monte de 403 px après la première image, puis ne
  bouge plus.
- **Cause** : l'essai. Il choisissait le bloc à suivre pendant que l'image se
  prépare, avant que la page ait repris sa place. Il a suivi une figure juste
  au-dessus du paragraphe lu. La page tient ce paragraphe, et la figure grandit
  vers le haut quand son image arrive (403 px).
- **Statut** : corrigé le 2026-12-23. Le bloc se choisit dans la première image
  peinte, et la sonde qui filme passe après tous les observateurs de la page.
- **Mesures** : cause déduite des positions du run, pas reproduite : 0 échec sur
  plus de 150 films dans WebKitGTK. Après : 6 essais sur 6 dans Chromium, 6 films
  sur 6 dans WebKitGTK, et l'essai échoue toujours si la page cesse de reprendre
  sa place.

### `gallery/tests/e2e/docx_studio.spec.ts` — « docx: Proposer demande au chat un brouillon de réponse, que l'on relit et envoie sous son nom » (projet `chromium`)

- **Vu** : run 51439265825 (PR #308, e2e 2/2), le 2026-12-23.
- **Symptôme** : `expect(field).toHaveValue("Bonne remarque, …")`, « element(s)
  not found » : la carte reste sur « Rédaction du brouillon ».
- **Cause** : un défaut de l'app. Demander une autre version efface le brouillon
  affiché, mais la demande ne disait pas lequel. Quand elle arrivait après le
  brouillon suivant, elle l'emportait aussi, et il ne venait jamais.
- **Statut** : corrigé le 2026-12-23. La page dit la date du brouillon qu'elle
  montrait (`at`), et le serveur laisse un plus récent en place. L'essai retient
  la demande jusqu'à ce que le nouveau brouillon soit écrit.
- **Mesures** : avec 150 ms de retard sur cette demande, 2 échecs sur 6 avant.
  Essai livré, 3 instances à la fois : 10 échecs sur 12 avant, 0 sur 30 après.

### `gallery/tests/e2e/latex_reading_rest.spec.ts` — « a whole thesis opens on the sentence you read, and nothing moves while the rest takes shape » (projet `webkit-pdf-refresh`)

- **Vu** : run 51449679506 (PR #308, e2e 1/2), le 2026-12-23.
- **Symptôme** : la phrase suivie passe de 357,27 à 358,45 px quand le dernier
  bloc se réveille (`parti de {"top":357.27,"asleep":350,"seen":0}`).
- **Cause** : un défaut de l'app. Une correction défile d'un nombre entier de
  pixels et garde la fraction qui manque pour la suivante. Le défilement qu'elle
  produit passait pour un geste : la Lecture reprenait son repère là où elle
  était, et oubliait la fraction. Quelques corrections de suite faisaient plus
  d'un pixel.
- **Statut** : corrigé le 2026-12-23. `reading_place.ts` reconnaît ses propres
  défilements et garde le repère.
- **Mesures** : la même ouverture filmée dans WebKitGTK, 15 films sur 15 glissent
  de plus d'un pixel avant (1,11 px), 0 sur 15 après (0,44 px au plus).

### `gallery/tests/e2e/latex_diff_place.spec.ts` — « Reading mode starts from what it shows, and the key decides that passage » (projet `chromium`)

- **Vu** : run 51498914513 (PR #295, e2e 2/2), le 2026-12-24.
- **Symptôme** : le fichier garde l'ancien texte du passage 2 pendant 5 s : le
  dernier ⌥⌫ n'a rien décidé.
- **Cause** : un défaut de l'app. En Lecture, la première touche amène le passage
  par un défilement doux. Une deuxième, avant la fin, trouvait le passage encore
  hors de l'écran et y retournait au lieu de le décider.
- **Statut** : corrigé le 2026-12-24. En route vers un passage, la Lecture le
  compte comme vu ; la main sur la page, ou un défilement qui s'en éloigne,
  reprend ce que montre l'écran. L'essai appuie pendant le défilement.
- **Mesures** : essai livré, 12 passages, 3 à la fois : 12 échecs avant, 0 après.
- **Vu encore**, le 2026-12-24, toute la suite jouée au cloud sur trois ouvriers :
  « 1 / 1 » au lieu de « 1 / 2 ». Cette fois la cause est dans l'essai. Il
  attendait le fichier, pas la page, et s'éloignait avant qu'elle ait reçu la
  réponse du disque. Elle partait alors vers le passage suivant, et la touche
  décidait celui-là. L'essai attend maintenant « 2 / 2 ». Réponse du disque
  retenue 0,4 s : 3 échecs sur 3 avant, 0 après.
- **Vu une troisième fois**, le 2026-12-24 : job 159324709845 (PR #312, e2e 2/2),
  même symptôme que la première. Encore un défaut de l'app. Sur le Mac, le
  défilement tourne à part de la page : celui d'avant, vers le passage 55, court
  encore une image ou deux après qu'on en a demandé un autre dans l'autre sens.
  La Lecture croyait la page emmenée ailleurs, et la touche y retournait au lieu
  de décider. Cet élan ne compte plus tant qu'on n'a pas commencé à s'approcher.
- **Reproduire** : Chromium défile comme sur le Mac avec `--disable-lcd-text
  --enable-prefer-compositing-to-lcd-text`. Le même essai, six à la fois :
  12 échecs sur 60 avant, 0 sur 60 après. Sans ces options, 0 sur 60 même avant.
- **Vu une quatrième fois**, le 2026-12-29 : job 162190370178 (PR #350, e2e 2/2,
  projet `webkit-scroll`), « 1 / 1 » au lieu de « 1 / 2 ». Encore un défaut de
  l'app. Quand du texte change de hauteur en route, la page se recale et repart
  (`resume`). Elle oubliait alors qu'elle s'approchait déjà : l'emmener ailleurs à
  cet instant passait pour l'élan d'un défilement d'avant, et la touche décidait le
  passage 55, hors de l'écran. Elle s'en souvient maintenant.
- **Mesures** : l'essai « leaving a trip that just started again… » provoque ce
  moment. Chromium avec les options du Mac, cinq à la fois : 30 échecs sur 30
  avant, 0 sur 30 après. Ce moment n'a pas été filmé sur la CI : le lien avec ce
  rouge vient du symptôme, identique.

### `gallery/tests/e2e/latex_diff_place.spec.ts` — « in Reading mode, turning back on the way shows that passage again, and the key decides it » (banc WebKitGTK du cloud)

- **Vu** : au cloud, pas encore sur la CI, le 2026-12-29. Quatre jeux à la fois :
  2 échecs sur 40 avec le code de main, 2 sur 40 avec la correction ci-dessus.
- **Symptôme** : après la décision, la page s'arrête à 954 px du passage suivant
  (`Expected: 0, Received: 954`).
- **Cause** : inconnue.
- **Statut** : ouvert. Propriétaire et échéance à fixer par Thierry.

### `tests/visual/chat-defilement.spec.ts` — « redescendre à la fin reprend le suivi »

- **Vu** : jobs 159316474315 (main ddb75e3) et 159324709620 (PR #312), e2e 1/2,
  le 2026-12-24.
- **Symptôme** : le bouton « Revenir à la fin » se voit encore sur 54 ou 55
  images au lieu d'aucune.
- **Cause** : un défaut de l'app. Le navigateur arrête la molette à la fin qu'il
  connaît. Un paragraphe arrivé au même instant pousse cette fin de 41 px, plus
  que les 32 px qui comptent encore comme « à la fin » : on y était pourtant, et
  la vue ne suivait plus la réponse.
- **Statut** : corrigé le 2026-12-24. On se compare à la plus proche des fins que
  le fil a eues pendant le geste (`src/lib/chat/readerScroll.ts`).
- **Mesures** : molette donnée à 80 moments de l'écriture, 5 perdues avant, 0
  après. Un paragraphe toutes les 60 ms, 60 passages : 2 perdues avant, 0 après.

### `tests/visual/chat-activity-dock.spec.ts` — « live activity stays in the transcript tail and shows above the composer at the end »

- **Vu** : au cloud, pas encore sur la CI. 1 échec sur 4 avec quatre essais à la
  fois, le 2026-12-24 ; 31 sur 32 avec huit, sur le code d'avant comme d'après la
  correction ci-dessus.
- **Symptôme** : `animation-name` vaut `none` au lieu de `label-sweep`, ou
  `.turn-activity-glyph` n'est plus là.
- **Cause** : dans l'essai. Le banc `#chatbench-livestream` joue un tour à
  l'heure réelle, et la pensée remplace la phrase animée après 260 ms. Sur une
  machine chargée, l'essai regarde trop tard.
- **Statut** : corrigé le 2026-12-24. Le banc `#chatbench-livestream-attente`
  reste sur l'attente jusqu'à ce que l'essai lance l'horloge
  (`chatbench-play`).

### `rust/crates/atelier-providers` — `initialization_timeout_closes_unready_connection_and_recovers`

- **Vu** : job 159526808196 (PR #315, `verify`), le 2026-12-24.
- **Symptôme** : « Codex n'a pas répondu à temps (initialize) » à la reprise.
- **Cause** : l'essai. Il attend exprès deux secondes qu'un faux Codex muet soit
  abandonné, puis laissait ces mêmes deux secondes au suivant pour démarrer
  Python. Sur une machine chargée, c'est trop court.
- **Statut** : corrigé le 2026-12-24. La reprise a trente secondes. Preuve, avec
  un Python qui met 2,3 s à démarrer : la même erreur avant, réussi après.

### `src/components/BrowserTab.test.tsx` — « importe les favoris de Vivaldi sans doublon et dit combien » (Vitest)

- **Vu** : job 159174210053 (PR #310, `verify`), le 2026-12-24.
- **Symptôme** : `expected [ 'Glacier 0' ] to deeply equal [ 'Glacier 0', 'nsidc.org' ]`.
- **Cause** : l'essai. Il attend le message « 2 favoris importés », puis lit
  aussitôt `localStorage`. Le message part avant le dessin, et les favoris
  s'écrivent dans un effet, après lui. Quand le dessin dépasse la tranche de
  React (5 ms), l'effet passe au tour suivant, et la lecture peut le devancer.
- **Statut** : corrigé le 2026-12-24. L'essai attend l'enregistrement.
- **Mesures** : le même essai, chaque élément créé ralenti d'une milliseconde,
  quatre séries de 150 à la fois avec deux processus qui occupent le
  processeur : 3 échecs sur 600 avant, 0 sur 600 après. Sans ce ralenti,
  0 échec sur 240 ici.

### `gallery/tests/e2e/latex_selection.spec.ts` — « in Reading mode a drag over a note, a badge, the outline or the bar stays in the text » (projet `chromium`)

- **Vu** : job 159196540096 (PR #310, e2e 2/2), le 2026-12-24.
- **Symptôme** : `TypeError: Cannot read properties of null (reading 'x')`, au
  moment de lire la place de la pastille `.texread-annotation-number`.
- **Cause** : l'essai. La Lecture refait toutes ses pastilles chaque fois que sa
  hauteur change, donc plusieurs fois pendant que la page prend forme.
  `boundingBox()` trouve la pastille, puis la mesure dans un second échange ;
  entre les deux elle a pu être remplacée, et la mesure vaut `null`.
- **Statut** : corrigé le 2026-12-24. La place se lit dans la page, d'un seul pas.
- **Mesures** : le même essai, pastilles refaites à chaque image : 22 échecs sur
  30 avant, tous avec ce message, 0 sur 30 après. Sans rien forcer, 0 échec sur
  30 après.

### `gallery/tests/e2e/docx_versions.spec.ts` — « docx: au clavier, on va de la page à la liste et on revient au même endroit » (projet `webkit-docx`)

- **Vu** : job 159215295098 (PR #310, e2e 1/2), le 2026-12-24.
- **Symptôme** : `expect(asked).toHaveLength(1)`, « Received length: 2 » : la
  version du bas de la liste a été demandée, puis celle où l'on s'arrête.
- **Cause** : l'essai. La liste montre une version après 90 ms sur sa rangée,
  pour qu'on la traverse sans tout ouvrir. L'essai envoyait Fin puis ↑ en deux
  commandes ; sur une machine chargée il passe plus de 90 ms entre les deux, et
  la première version s'ouvre, à raison.
- **Statut** : corrigé le 2026-12-24. Les deux touches arrivent d'un seul geste.
- **Mesures** : le même essai, chaque commande partie avec 0 à 150 ms de retard :
  13 échecs sur 30 avant, tous avec ce message, 0 sur 30 après. Sans ce retard,
  0 échec sur 30 ici, même avec huit processus qui occupent le processeur.

### `gallery/tests/e2e/diff.spec.ts` — « latex: saves racing the first restore of a second page keep both interventions » (projet `chromium`)

- **Vu** : job 159538189000 (PR #316, e2e 1/2), le 2026-12-24. Cette PR ne touche
  ni l'éditeur LaTeX ni son journal des versions.
- **Symptôme** : `count: 3, distinctIds: 3` au lieu de 2 et 2, encore après 7 s.
  Rien n'est perdu : le journal garde une intervention de trop. Ce n'est donc pas
  la perte corrigée le 2026-10-18 (première entrée de ce registre).
- **Cause** : inconnue. Les deux enregistrements sont posés à la main par l'essai ;
  la troisième intervention vient de la page elle-même, on ne sait pas d'où.
- **Mesures** : 0 échec sur 30 ici avec six pages à la fois, 0 sur 30 avec le
  processeur du navigateur ralenti cinq fois.
- **Statut** : ouvert. Au prochain rouge, faire dire à l'essai la source et le texte
  des trois interventions.
- **Propriétaire** : le fil du LaTeX (proposé). **Échéance** : à sa reprise.

### `gallery/tests/e2e/editor_cm6_scroll.spec.ts` — « external merge keeps a distant selection and viewport while the review opens » (projet `webkit-scroll`)

- **Vu** : job 159577179670 (PR #315, e2e 2/2), le 2026-12-24. Cette PR ne touche
  rien de ce que l'éditeur LaTeX charge.
- **Symptôme** : `expect(after.length).toBeGreaterThan(20)`, « Received: 20 ». La
  ligne lue n'a pas bougé : il manque une image au relevé.
- **Cause** : l'essai. Il relève la hauteur de la ligne à chaque image peinte et en
  exige plus de vingt, mais lit le relevé dès que la fusion est faite. Une machine
  lente peint moins d'images dans ce temps.
- **Statut** : corrigé le 2026-12-24. L'essai attend d'avoir ses images avant de juger.
- **Mesures** (Chromium) : avec une image toutes les 180 ms ou plus, l'ancien essai
  échoue avec 5 images, le nouveau passe. Sans ce retard, le nouveau passe aussi.

### `gallery/tests/e2e/docx_studio.spec.ts` — « accepter une modification loin d'un tableau coupé en deux feuilles… » (projet `webkit-docx`)

- **Vu** : job 159595069852 (PR #317, e2e 1/2), le 2026-12-24.
- **Symptôme** : `Test timeout of 30000ms exceeded`, sans attente fautive.
- **Cause** : l'essai. Il ajoutait une quinzaine de lignes une par une, et la page
  ne relit le disque que toutes les 1,5 s : 21 s d'attente. Sur les 36 passages
  verts d'avant, depuis le 2026-12-23, il prenait de 25,5 à 29,5 s sur les 30
  permises, 29,3 s sur main.
- **Statut** : corrigé le 2026-12-24. Les lignes qui laissent le tableau entier
  s'ajoutent d'un coup, les dernières une à une.
- **Mesures** : 26,8 s avant, 10,8 s après dans Chromium ; 25,9 s avant, 12,3 s
  après dans WebKitGTK.

# Atelier Studio · CPU du chat et mémoire PDF

[PR 334](https://github.com/tofunori/atelier-studio/pull/334) · [Différence entre les deux versions](https://github.com/tofunori/atelier-studio/compare/e797dc6862931bc53561df75e121992a1efb63ef...3301c28ea4acdb51a3218a52e2cf61cb87d7302d) · [Résultats sur GitHub](https://github.com/tofunori/atelier-studio/pull/334/checks)

<a id="bilan"></a>

[Accueil et commandes](README.md) · [Première campagne](audit.md) · [Code et tests](revue.md)

## Le chat et les lecteurs PDF

Campagne du 27 décembre 2026 dans Chromium sous Linux sur des données synthétiques. La comparaison principale porte sur `e797dc68` et `3301c28e`, deux révisions de la même PR.

- **−23 %** de temps CPU médian en suivant la réponse
- **−48 %** de temps CPU en relisant le début du fil
- **+1 %** de mémoire du rendu à 1,2 s après fermeture de huit PDF

### Ce que l’on peut attendre

**Chat.** Pendant huit secondes de réponse, Chromium utilise 8,97 → 6,92 s CPU en médiane. Si l’on remonte le fil, la nouvelle version espace les mises à jour invisibles. Les 196 essais de flux contrôlés ont retrouvé le texte attendu.

**PDF.** Pour huit onglets Zotero illustrés, on passe de 849 à 690 Mio pendant la consultation. Seize secondes après fermeture, les médianes sont de 184 et 185 Mio. Les onglets et la position de lecture sont conservés pendant la mise en veille.

**La conclusion sur les fuites est limitée.** Dans la série de 120 fermetures par version, aucun des cadres PDF retirés ne reste accessible après les collectes de contrôle. Le gain se voit surtout pendant la lecture et au moment où le lecteur rend les surfaces de dessin.

### Ce qui change à l’usage

- **Lire un autre volet.** Quand la galerie ou un sous-agent recouvre la conversation, la réponse continue d’arriver. Au retour, le fil affiche le texte reçu et retrouve le passage en cours de lecture.
- **Quitter un aperçu.** Deux essais distincts de la galerie autonome couvrent le PDF et LaTeX. Pour chacun, douze tâches de lecture restaient actives après douze fermetures. Après correction, aucune ne reste active.

[Sommaire](#sommaire) · [Résultats des tests](#tests) · [Mesures à faire sur Mac](#garde)

<a id="sommaire"></a>

## Guide de lecture

Les premières sections comparent la consommation du chat. La deuxième partie suit les lecteurs PDF de l’ouverture au repos. Les sections consacrées à une correction isolée indiquent les deux révisions comparées.

| Thème | Sections |
| --- | --- |
| Chat visible | [Temps CPU](#chat) · [Dispersion des mesures](#paires) · [Saisie et fluidité](#clavier) · [Réponses longues](#flux) |
| Arrière-plan et retours | [Chat au repos](#repos) · [Chat et Zotero ensemble](#mixte) · [Commande masquée](#outil-cache) · [Retour au texte](#navigation) |
| Zotero | [Zotero · huit PDF](#groupe) · [Après la fermeture](#mesure) · [Mémoire anonyme](#anonyme) · [Variabilité entre sessions](#sessions) |
| PDF | [Dessin et mémoire](#surfaces) · [Fermetures répétées](#long) · [Galerie autonome](#grille) |
| LaTeX | [LaTeX dans la galerie](#grilletex) · [Dernier PDF de l’éditeur](#dernier-pdf) · [Aperçu à côté du texte](#scindee) · [Échanges entre PDF et source](#integrite-notes) · [Notes du PDF compilé](#retour-source) |
| Vérifications | [Autres régressions](#suite) · [État des tests](#tests) · [Suivi des performances](#garde) · [Méthode et sources](#methode) |

<a id="chat"></a>

## Le coût d’une réponse

Le même historique de 2 000 événements et les mêmes fragments arrivent dans la version web de production. Chaque scénario du tableau comprend huit paires d’essais de huit secondes. La dernière colonne compte les paires où la nouvelle version utilise moins de CPU.

| Pendant le flux | Avant, s | Après, s | Écart | En baisse |
| --- | ---: | ---: | ---: | ---: |
| Réponse suivie | 8,97 | 6,92 | −23 % | 8/8 |
| Relecture du début | 7,96 | 4,17 | −48 % | 8/8 |
| Saisie simultanée | 9,99 | 7,74 | −23 % | 7/8 |
| Mot par mot | 6,80 | 5,64 | −17 % | 8/8 |
| Texte scientifique | 9,36 | 6,66 | −29 % | 8/8 |
| Fil annoté | 10,01 | 7,70 | −23 % | 8/8 |

### Ce qui change dans le rendu

La fin du message est observée séparément de son début. Si elle sort de l’écran, l’interface publie au plus quatre mises à jour par seconde. Au retour, elle montre d’emblée les fragments reçus. Les nouveaux mots peuvent ensuite reprendre leur animation.

Le fondu porte sur les 40 derniers mots. Chaque mot garde son identité lorsque cette fenêtre avance. En lecture directe, le recalcul des styles prend 1,81 → 0,40 s en médiane. Pour la mise en page, on mesure 0,18 → 0,24 s.

Une seconde de temps réel peut consommer plusieurs secondes CPU si plusieurs processus tournent ensemble. Les chiffres cumulent les processus de Chromium. Les calculs d’un fournisseur d’IA externe ne sont pas inclus.

<a id="paires"></a>

## Les gains se répètent-ils ?

Le tableau précédent compare les médianes de deux séries. Pour voir si le changement se retrouve sur des démarrages voisins, on compare ici les deux versions **au sein de chaque paire**. Une valeur négative indique moins de CPU pendant le flux. La colonne centrale résume huit variations individuelles.

| Variation par paire | Minimum | Médiane | Maximum | Baisse |
| --- | ---: | ---: | ---: | ---: |
| Réponse suivie | −32,9 % | −21,8 % | −12,6 % | 8/8 |
| Relecture du début | −64,5 % | −45,9 % | −31,7 % | 8/8 |
| Saisie simultanée | −30,6 % | −23,5 % | +3,3 % | 7/8 |
| Mot par mot | −27,6 % | −20,4 % | −3,9 % | 8/8 |
| Texte scientifique | −41,9 % | −28,2 % | −18,1 % | 8/8 |
| Fil annoté | −33,7 % | −21,8 % | −3 % | 8/8 |

### Une part du travail peut être différée

Le CPU baisse dans 79 sur 80 paires en incluant la fin, tous scénarios du banc principal confondus. Le passage au Markdown définitif peut encore demander du calcul. Le tableau suivant inclut le retour à l’affichage final. La colonne d’écart présente la variation entre médianes des temps totaux.

| Avec la fin du tour | Avant, s | Après, s | Écart | Baisse |
| --- | ---: | ---: | ---: | ---: |
| Réponse suivie | 9,65 | 7,64 | −21 % | 8/8 |
| Relecture du début | 9,32 | 5,28 | −43 % | 8/8 |
| Saisie simultanée | 10,80 | 8,45 | −22 % | 7/8 |
| Mot par mot | 7,54 | 6,13 | −19 % | 8/8 |
| Texte scientifique | 9,93 | 7,34 | −26 % | 8/8 |
| Fil annoté | 10,71 | 8,21 | −23 % | 8/8 |

Les 80 paires comprennent aussi les deux modes de réflexion et la saisie sous contrainte. La charge de la machine, l’ordre des passages et le navigateur font varier les temps. Quand le signe change selon la paire, il serait imprudent de promettre un gain pour chaque réponse.

Les [séries du chat](donnees/mesures.json) permettent de retrouver les deux présentations. Sur les six scénarios à huit paires, chaque version passe quatre fois en premier.

<a id="clavier"></a>

## Écrire pendant la réponse

Le banc ajoute une lettre toutes les 175 ms pendant le flux. Les huit paires du parcours standard représentent 360 touches par version. Le texte saisi est contrôlé à la fin de chaque essai. Chaque délai va de l’événement clavier au deuxième appel de rafraîchissement de l’écran.

| Saisie | Mesure | Avant | Après |
| --- | --- | ---: | ---: |
| Parcours standard | Médiane | 32 ms | 29 ms |
| Parcours standard | 95ᵉ centile | 62 ms | 54 ms |
| Un processeur | Médiane | 45 ms | 35 ms |
| Un processeur | 95ᵉ centile | 112 ms | 91 ms |
| Deux processeurs | Médiane | 33 ms | 29 ms |
| Deux processeurs | 95ᵉ centile | 71 ms | 52 ms |

Le 95ᵉ centile décrit les touches les plus lentes. Les essais contraints utilisent un ou deux processeurs logiques, dix paires de six secondes et 340 touches par version et par configuration. Ce sont des mesures du navigateur, sans clavier physique.

### Tâches de plus de 50 ms

| Contexte | Avant | Après | En baisse |
| --- | ---: | ---: | ---: |
| Parcours standard | 7,5 | 6 | 6/8 |
| Un processeur | 8,5 | 4,5 | 8/10 |
| Deux processeurs | 5,5 | 4 | 6/10 |

Le champ de saisie garde un seul observateur de largeur. Une ligne qui tient déjà dans le champ évite les réécritures de hauteur. À plusieurs lignes, la mesure garde en place le reste du fil pour limiter les déplacements de lecture.

Les médianes de tâches longues sont calculées par essai. Les centiles de latence regroupent les frappes individuelles. La durée mesurée n’inclut pas le délai matériel de l’écran.

<a id="flux"></a>

## Textes longs et cas limites

Le premier scénario démarre la mesure après l’affichage d’une réponse de 32 377 caractères. Les deux suivants reproduisent des arrivées rapides avec le réglage « Réduire les animations ». Les deux derniers exercent l’aperçu et le détail du raisonnement.

| Scénario | Avant, s | Après, s | Écart | Paires |
| --- | ---: | ---: | ---: | ---: |
| Réponse déjà longue | 10,02 | 7,13 | −29 % | 6 |
| Animations réduites | 6,63 | 4,25 | −36 % | 6 |
| Réduites, hors écran | 7,21 | 3,88 | −46 % | 6 |
| Pensée repliée | 6,93 | 5,29 | −24 % | 6 |
| Pensée dépliée | 9,52 | 5,14 | −46 % | 6 |

### Continuité du texte et accessibilité

Revenir dans un fil achevé ne relance plus la frappe. Le passage d’une réponse visible à son texte définitif conserve sa progression. Sur une réponse encore en cours, le retour dans un autre fil peut rejouer jusqu’à 600 caractères. La liste conserve les relais entre rangées seulement pendant la consultation du même fil.

Avec la réduction des animations, les mots visibles s’affichent immédiatement. Hors écran, 40 fragments en deux secondes déclenchent huit publications dans le test à horloge contrôlée. Le retour affiche la totalité du texte sans minuterie résiduelle.

### Coût propre au traitement du Markdown

| Texte traité | Avant, ms | Après, ms |
| --- | ---: | ---: |
| Paragraphe simple | 271,53 | 0,40 |
| Article structuré | 737,27 | 56,95 |
| Extraits de code | 601,73 | 68,79 |
| Texte et formules | 902,66 | 735,88 |

Ces quatre mesures isolent les fonctions de découpage sous Node.js avec `91e77f96` comme témoin. Dix paires par cas, par ajouts de 100 caractères. Les sorties concordent sur 51 536 variantes. Ces gains ne se transposent pas directement au rendu complet.

<a id="repos"></a>

## Le CPU redescend-il après une réponse ?

Chaque essai ouvre un historique de 2 000 événements, laisse le chat au repos, livre 18 fragments en six secondes, puis vérifie la réponse définitive. La dernière fenêtre s’ouvre au moins trois secondes après le signal de fin. Chaque mesure dure six secondes.

| Fenêtre | Chromium avant, s | PR, s | Rendu avant, s | PR, s |
| --- | ---: | ---: | ---: | ---: |
| Avant | 0,21 | 0,08 | 0,07 | 0,04 |
| Réponse | 7,12 | 4,75 | 5,91 | 3,85 |
| Après | 0,08 | 0,07 | 0,06 | 0,05 |

| Après la fin | 0,08 | 0,07 |

### Que reste-t-il à l’écran ?

| Après la réponse | e797dc68 | 3301c28e |
| --- | ---: | ---: |
| Recalculs de style, médiane | 0 | 0 |
| Mises en page, médiane | 0 | 0 |
| Bulles en direct, maximum | 0 | 0 |
| Animations du fil, maximum | 0 | 0 |
| Animations de la page, maximum | 0 | 0 |

Le navigateur peut encore traiter ses propres tâches. Les compteurs d’animation donnent l’état à la fin de la fenêtre. Ils ne mesurent pas chacune des images dessinées entre les relevés.

Six paires, ordre alterné, un nouveau navigateur par version et par paire. Les durées sont des médianes. La colonne de rendu est incluse dans le total de Chromium. Voir les scénarios `repos-idleBefore`, `repos-sustained` et `repos-idleAfter`.

<a id="mixte"></a>

## Fermer le PDF pendant que le chat écrit

Le même écran présente la bibliothèque Zotero et une conversation de 2 000 événements. Un PDF de douze pages est ouvert. Le chat reçoit 48 fragments en douze secondes. À mi-parcours, l’onglet PDF se ferme. La bibliothèque reste affichée et la réponse continue.

| Par démarrage | e797dc68 | 3301c28e | En baisse |
| --- | ---: | ---: | ---: |
| CPU pendant le flux, s | 14,45 | 13,67 | 4/6 |
| Avec le texte final, s | 15,23 | 14,49 | 4/6 |
| Constat du retrait, ms | 84 | 67 | 3/6 |
| PSS du rendu en lecture, Mio | 439,8 | 395,8 | 6/6 |
| 1,2 s après retrait, Mio | 378,3 | 322,2 | 6/6 |
| Après le repos final, Mio | 210 | 207,1 | 6/6 |

**Lecture simultanée.** Les 24 réponses sont complètes. À chaque retrait, le fil affiche déjà du texte et en reçoit encore après la fermeture. Le navigateur ne signale aucun worker dédié au contrôle suivant. À la fin de la réponse, l’écart maximal au bas du fil est de 0 pixels.

Un envoi était en retard de 251 ms dans la quatrième paire, au-delà des 250 ms entre envois. Avant de rejouer la paire complète, le CPU médian était de 14,02 → 14,52 s. Le gain de CPU dans ce scénario reste incertain.

Deux lectures successives par démarrage, six paires de démarrages. Le tableau prend la médiane des deux lectures, puis celle des démarrages. La détection du retour de la bibliothèque est interrogée toutes les 60 ms. Le CPU inclut chat, lecteur et navigateur. Le serveur de galerie tourne à part. Voir `mixte-chat` et `mixte-pdf`. Le champ `originalRound4` donne la paire initiale.

<a id="outil-cache"></a>

## Une commande se termine sous la galerie

Le chat garde la ligne en mémoire pour retrouver sa position. Une révision intermédiaire gardait aussi le reflet du libellé et le chronomètre une fois la commande terminée. La version corrigée les suspend dès que la galerie couvre le fil. Au retour, le temps affiché tient compte du travail effectué en arrière-plan.

| Galerie au premier plan | e797dc68 | 8208f369 | 3301c28e |
| --- | --- | --- | --- |
| En cours, s CPU | 1,65 | 2,07 | 0,07 |
| Recalculs de style | 310 | 310,5 | 0 |
| Après la fin, s CPU | 0,185 | 2,23 | 0,20 |
| Recalculs de style | 0 | 290,5 | 0 |
| Boucles actives après la fin | 0 | 1 | 0 |
| Retour vu par le pilote, ms | 114 | 215 | 238 |

Le témoin `e797dc68` arrêtait déjà le reflet à la fin de la commande. La colonne centrale mesure la régression de `8208f369`. Les trois colonnes permettent de distinguer sa correction du gain obtenu par rapport au début de cette passe.

Six lancements par révision, un pour chaque ordre de passage. Deux fenêtres par lancement, avant et après le signal de fin. Fil de 2 000 événements, galerie simulée et commande locale simulée. Les 18 retours montrent la réponse exacte. Voir `commande-active` et `commande-hidden`.

<a id="navigation"></a>

## Que voit-on en revenant au chat ?

Le témoin continue de préparer le texte quand on travaille dans la galerie. Au retour, le texte complet figure déjà dans la page. La version optimisée reporte ce travail au moment où le chat redevient visible. On peut mesurer le délai qu’ajoute ce choix.

| Mesure, en ms | e797dc68 | 3301c28e |
| --- | --- | --- |
| Retrait de la galerie | 0,5 | 0,5 |
| Texte complet dans la page | 0,6 | 77,8 |
| Premier rappel après le texte | 23,4 | 83,8 |
| Deuxième rappel après le texte | 42,3 | 97,7 |
| Aller-retour de Playwright | 88,5 | 171,8 |

**Effet à l’écran.** L’observateur vérifie le texte dans le document, puis attend deux rappels d’animation. Entre les deux, le navigateur peut dessiner une image. Ces temps excluent le délai du moniteur. La mesure du pilote inclut les échanges avec le cadre de la galerie et son propre contrôle de la réponse.

Les vingt réponses sont exactes. Après réception du signal, le deuxième rappel intervient en médiane 55,3 ms plus tard avec la suspension. La différence des mesures du pilote atteint 83,3 ms.

Dix paires supplémentaires, ordre alterné. Le fil de 2 000 événements reçoit une commande et une réponse sous une galerie simulée. Deux secondes de mesure par phase. Un observateur local date le retour, séparément de la campagne CPU. Voir `navigation`.

<a id="groupe"></a>

## Huit PDF dans la bibliothèque

Le test ouvre huit PDF illustrés à partir de 5 000 références Zotero fictives. Il ferme les huit onglets et recommence cinq fois. L’essai est répété dans six navigateurs neufs par version. Chaque onglet doit afficher le texte du bon document et une page dessinée.

| Moment | Avant | Après | Écart, Mio |
| --- | ---: | ---: | ---: |
| Bibliothèque seule | 220,1 | 217,4 | −2,7 |
| Huit onglets ouverts | 849,5 | 690 | −159,5 |
| Après 1,2 s | 315,8 | 318,7 | +2,9 |
| Après 6 s | 326,1 | 316,8 | −9,3 |
| Après 16 s | 183,9 | 184,9 | +1 |
| Collecte demandée | 175,2 | 175,9 | +0,6 |

### Ce qui explique l’écart

Le nombre médian de lecteurs chargés passe de 8 à 5 pour huit onglets. Au-delà du quatrième, un ancien lecteur masqué peut se mettre en veille après six secondes. Il doit y consentir. Si une recherche, une annotation ou un autre travail le retient, il reste ouvert.

Au retrait, le lecteur interrompt ses rendus et extractions de texte. Les surfaces de dessin encore attachées sont vides au retrait des 240 cadres, mises en veille comprises. Ce nombre était de 0 auparavant.

La mémoire est la somme des PSS des processus de rendu. Les lectures à 1,2 s suivent chaque lot. Celles à 6 et 16 s suivent uniquement le dernier lot. Aucune collecte de mémoire n’est demandée avant la dernière ligne.

<a id="mesure"></a>

## Un PDF à la fois

La même bibliothèque sert ici à ouvrir et fermer dix lecteurs successifs par navigateur, un à la fois. Six passages par version donnent 60 fermetures. Le dernier retrait de chaque passage est suivi pendant un peu plus de deux minutes.

| Moment | Avant | Après | Écart, Mio |
| --- | ---: | ---: | ---: |
| Pendant la lecture | 382,7 | 378,1 | −4,6 |
| 1,2 s après retrait | 243,8 | 243,4 | −0,4 |
| 6 s | 242,6 | 220,1 | −22,4 |
| 16 s | 181 | 181,3 | +0,4 |
| 35 s | 174,2 | 174,4 | +0,2 |
| 65 s | 173,6 | 173,7 | +0,1 |
| 125 s | 170,2 | 170,8 | +0,5 |
| Collecte demandée | 165,2 | 165,6 | +0,4 |

Après 125 secondes, on mesure 170,2 → 170,8 Mio. Le relevé suit la dixième fermeture. Les premières ressources libérées sont les surfaces de dessin attachées et les tâches de lecture.

### La mémoire n’est pas rendue en une seule fois

- **Au retrait**, les surfaces attachées sont vides dans les 60 cas de la nouvelle version. À 1,2 seconde, on ne détecte plus de lecteur, d’onglet ni de processus de travail dédié à PDF.js dans les deux versions.
- **Après huit PDF**, le tas JavaScript à 1,2 seconde passe de 38,1 à 41,9 Mio. À 16 secondes, les valeurs sont 23,9 → 24,1 Mio. Le total de mémoire peut remonter temporairement au repos.
- **Sans provoquer de collecte**, à 16 s du dernier retrait de chaque série, aucun des 240 cadres des lots de huit ni des 60 cadres des lectures individuelles ne reste accessible dans les deux versions. Le résultat des lectures individuelles est identique à 125 s.
- **Après collecte**, aucune des 300 références faibles aux cadres retirés par version ne donne encore accès à son lecteur. Un lecteur injoignable peut laisser de la mémoire en réserve dans Chromium.

<a id="anonyme"></a>

## Quelle mémoire le rendu conserve-t-il ?

La PSS tient compte des pages que les processus se partagent. Elle inclut du code et des fichiers qui peuvent rester disponibles après fermeture. La PSS anonyme couvre entre autres les allocations de l’application et du moteur web. Ces deux indicateurs se recouvrent. On ne peut pas les additionner.

| Huit PDF · Mio | Avant | Après | Excédent avant | Excédent après |
| --- | ---: | ---: | ---: | ---: |
| Huit onglets ouverts | 750 | 591,4 | +615,9 | +458,7 |
| Après 1,2 s | 252,8 | 255,9 | +117,1 | +122,1 |
| Après 6 s | 266,5 | 257,2 | +131,5 | +122,9 |
| Après 16 s | 124,2 | 125,2 | −11,7 | −8,5 |
| Collecte demandée | 115,7 | 116,3 | −19,2 | −17,2 |

| Un PDF · Mio | Avant | Après | Excédent avant | Excédent après |
| --- | ---: | ---: | ---: | ---: |
| Pendant la lecture | 290,4 | 285,5 | +154,9 | +149,8 |
| 1,2 s après retrait | 180,2 | 180,7 | +45,8 | +44,9 |
| 16 s | 121,2 | 122 | −13,3 | −13,8 |
| 125 s | 110,8 | 111,3 | −24,8 | −24,5 |
| Collecte demandée | 105,7 | 105,9 | −29,7 | −29,8 |

**Comment lire ces chiffres.** Chaque excédent soustrait au relevé la mémoire de l’ensemble des processus de rendu au début de la même session, puis le tableau prend la médiane de ces différences. Une valeur négative est possible si le navigateur a aussi libéré des ressources du démarrage.

### Quand les mesures sont-elles prises ?

Le chronomètre démarre quand le dernier cadre est retiré et que la bibliothèque est revenue. En tenant compte du temps de lecture des compteurs, la plage du relevé à 1,2 s est de 1,20 à 1,53 s. À 16 s, la plage est de 16,29 à 16,88 s. Pour le suivi prolongé, elle est de 125,55 à 126,06 s.

Le tas JavaScript rapporté séparément est celui de la cible observée. La PSS additionne les processus de rendu. Le GPU et le serveur Rust sont hors de cette mesure. Voir la [chronologie par démarrage](donnees/zotero.csv).

<a id="sessions"></a>

## Quand on relance le navigateur

Les cinq lots de huit documents partagent un navigateur. Ils réutilisent certaines allocations. Pour distinguer l’effet d’une session particulièrement lourde, chaque barre représente ici **la médiane d’un seul démarrage**. Les passages voisins forment une paire. L’ordre des deux versions alterne.

| Par session, en Mio | Avant | Après | Baisses |
| --- | ---: | ---: | ---: |
| Huit ouverts | 849,5 | 688,1 | 6 / 6 |
| Huit fermés · 1,2 s | 318,4 | 317,8 | 3 / 6 |
| Huit fermés · 16 s | 183,9 | 184,9 | 1 / 6 |
| Un fermé · 1,2 s | 245,2 | 243,8 | 4 / 6 |
| Un fermé · 125 s | 170,2 | 170,8 | 1 / 6 |

La médiane par démarrage diffère de celle des lots réunis. Après retrait de la mémoire de départ de chaque session, le supplément à 1,2 seconde pour huit documents évolue de **97,8 → 109,3 Mio**. À 16 secondes, on obtient −36,5 → −32 Mio.

Le dernier relevé à 16 ou 125 secondes suit la dernière fermeture. Le tableau interactif donne aussi les relevés initiaux et les résultats après collecte. Les scénarios `s-groupe` et `s-seul` conservent les paires de démarrages.

<a id="surfaces"></a>

## Que reste-t-il juste après le retrait ?

Quatre essais supplémentaires suivent chacun huit lecteurs. Deux observateurs encadrent le traitement de `pagehide`. Le premier compte les images dessinées et les toiles avant la fermeture du lecteur. Le second vérifie quelles surfaces gardent une largeur et une hauteur positives après son intervention.

| Lecteurs observés | Images décodées | Toiles attachées | Toiles, Mio estimés |
| --- | ---: | ---: | ---: |
| Avant | 24 → 0 | 24 → 24 | 34,4 → 34,4 |
| PR 334 | 26 → 0 | 26 → 0 | 36,8 → 0 |
| PR 334 · détail | 23 → 0 | 23 → 0 | 33,2 → 0 |
| Avant · détail | 28 → 0 | 28 → 28 | 39,1 → 39,1 |

Les deux versions ferment les images observées lors du dessin. La PR rend aussi la taille des toiles nulle. Le volume des surfaces correspond à quatre octets par pixel. Ce calcul théorique ne permet pas de prévoir ce que le système récupère effectivement.

### Pourquoi la mémoire redescend-elle plus tard ?

Sur les deux essais avec relevé détaillé de Chromium, on peut suivre la taille des tas des moteurs JavaScript et de rendu entre 1,2 et 16 secondes. Les chiffres des deux lignes décrivent des parties de la mémoire. Il ne faut pas les ajouter à la PSS.

| Taille du tas, Mio | Avant · de 1,2 à 16 s | PR 334 · de 1,2 à 16 s |
| --- | ---: | ---: |
| V8, fil principal | 67,1 → 30,3 | 72,7 → 30,1 |
| Blink, fil principal | 32,3 → 16,8 | 40,4 → 17,5 |

Le moment de la collecte varie. À 16 secondes, les références faibles permettent encore de retrouver 8 cadres dans le premier essai. Après la collecte demandée, le compte est nul dans les quatre essais.

Le diagnostic observe les appels de dessin et vérifie fréquemment les références faibles. Ces sondes peuvent modifier le calendrier de libération. Les mesures principales de Zotero n’utilisent ni ces sondes de dessin ni ces relevés détaillés avant la fin.

<a id="long"></a>

## 120 fermetures par version

Douze PDF illustrés tournent dix fois dans le même navigateur par version, sans capture réseau. La page doit être lisible avant fermeture. Entre deux lots de dix, le banc relève la mémoire après 1,2 seconde. Seul le dernier contrôle demande une collecte.

| Fermetures | Avant, Mio | Après, Mio |
| ---: | ---: | ---: |
| 10 | 254,2 | 268,8 |
| 20 | 270,4 | 307,7 |
| 30 | 292,3 | 331,7 |
| 40 | 276,3 | 325,7 |
| 50 | 275,6 | 324,4 |
| 60 | 272,5 | 323,2 |
| 70 | 294,1 | 312,8 |
| 80 | 318,8 | 287,4 |
| 90 | 317,7 | 288 |
| 100 | 313,9 | 314,3 |
| 110 | 313,9 | 281,9 |
| 120 | 314,3 | 296,3 |

| Moment | Avant | Après | Écart, Mio |
| --- | ---: | ---: | ---: |
| 10 fermetures | 254,2 | 268,8 | +14,6 |
| 120 fermetures | 314,3 | 296,3 | −18 |
| Après 16 s de repos | 185,4 | 166,8 | −18,6 |
| Collecte demandée | 174 | 152,7 | −21,3 |

Les maxima des douze relevés sont de **318,8 → 331,7 Mio**. La mémoire de départ diffère aussi, avec 196,6 → 219,4 Mio. Après collecte, les seules pages anonymes représentent 114,7 → 116,5 Mio. Le compteur du navigateur après le dernier lot indique 14 → 27 documents, puis 5 → 5 à 16 s. Ce test seul ne démontre pas de gain durable.

Ces essais détectent une rétention persistante d’objets accessibles. Ils ne permettent pas d’exclure toute fuite dans les moteurs graphiques ou après plusieurs jours d’usage.

<a id="grille"></a>

## Fermer le PDF ouvert dans la galerie

Dans le navigateur, le retour à la grille masquait le document en laissant fonctionner son lecteur. La fermeture retire maintenant la source du cadre. Le navigateur quitte la page du PDF et peut libérer les ressources de PDF.js. Le cadre reste disponible pour ouvrir un autre fichier.

**Mémoire proportionnelle des processus de rendu, en Mio**

| Mesure | ca6e39df | 7f6040a9 |
| --- | ---: | ---: |
| Grille de départ | 133,9 | 133,9 |
| PDF ouvert | 259,7 | 260,4 |
| Après 1,5 s | 246,9 | 170,6 |
| Après 6 s | 238,5 | 161,6 |
| Après collecte | 235,7 | 150,3 |

| Après le retour à la grille | Avant | Après |
| --- | ---: | ---: |
| Travailleur PDF.js encore actif | 12 sur 12 | 0 sur 12 |
| Surface de page encore présente | 12 sur 12 | 0 sur 12 |
| Tas JavaScript médian à 6 s, Mio | 9,7 | 10,7 |
| Mémoire du rendu à 6 s, Mio | 238,5 | 161,6 |

Six démarrages de Chromium par version, deux cycles par démarrage. Le même PDF de 12 pages et le même serveur Rust sont utilisés. La collecte explicite n’intervient qu’après le deuxième cycle. **L’écart à six secondes est de 76,9 Mio** avant toute collecte demandée.

La grille seule consommait déjà environ 134 Mio. Le navigateur peut garder des allocations pour les ouvertures suivantes après avoir rendu le lecteur. Ce scénario mesure l’aperçu de la galerie autonome. L’onglet Zotero de l’application est mesuré séparément.

Cette série utilise la commande de retour à la grille et isole le changement de durée de vie du cadre. Les tests de parcours vérifient également la réouverture et l’interruption du chargement.

<a id="grilletex"></a>

## Fermer l’aperçu et retrouver son texte

À la fermeture de la visionneuse, le navigateur gardait le moteur PDF et continuait à demander si le document avait changé. À la réouverture il recréait l’éditeur. La galerie signale désormais son état à l’éditeur LaTeX. Il suspend la lecture, libère le PDF et conserve le texte à reprendre.

**Mémoire proportionnelle du rendu dans Chromium · Mio**

| Mesure | 3f5ad6c0 | 2683876f |
| --- | ---: | ---: |
| Grille seule | 120,2 | 113,5 |
| Source et PDF | 237,7 | 225,6 |
| Après 1,5 s | 224,2 | 169,7 |
| Après 6 s | 214,1 | 161,6 |
| Après collecte | 211,5 | 151,7 |

| Dans l’éditeur de la galerie | Avant | Après |
| --- | ---: | ---: |
| Tâche PDF.js active après fermeture | 12 sur 12 | 0 sur 12 |
| Appels au serveur entre 1,5 et 6 s¹ | 2 | 0 |
| Même éditeur au second passage | 0 sur 6 | 6 sur 6 |
| Tas JavaScript médian à 6 s, Mio | 17,4 | 16,3 |
| Tas après collecte, Mio | 12 | 11,9 |

À six secondes, l’écart de **52,5 Mio** sur la mémoire de rendu dépasse largement celui du tas. Après collecte, les deux tas sont proches. Les deux versions avaient déjà retiré les surfaces de dessin. Les seules mesures du tas et des pages visibles auraient laissé passer la tâche active.

Six paires de démarrages alternées, deux cycles par navigateur. Le serveur local présente le même document LaTeX et le même aperçu de douze pages. Seul le dernier relevé demande une collecte. Un autre test de parcours vérifie la conservation des modifications du texte.

¹ Médiane par fermeture pour les seules requêtes qui vérifient la date du PDF. Voir `grilletex-repos` pour la mémoire et les tâches à 6 s.

<a id="dernier-pdf"></a>

## Le dernier PDF peut rester attaché à l’éditeur

Un volet fermé peut garder le document même après la disparition des canevas et du processus PDF. Quand la galerie conserve l’éditeur LaTeX, la révision garde pour chaque feuille un lecteur qui sait retrouver les mots de la page. Cette fonction garde à son tour le document et les douze pages préparées.

### Ce qui se passe après Échap

Le contrôle ouvre, ferme puis rouvre le même éditeur. Une référence faible suit chacun des documents et chacune des pages pdf.js. À chaque fermeture, le test attend trois secondes avant de demander deux collectes mémoire. Ces collectes servent uniquement à identifier les objets encore accessibles.

| Sur douze fermetures par situation | Avant | Après |
| --- | ---: | ---: |
| Redimensionnement transmis, documents retenus | 0 | 0 |
| Notification suspendue, documents retenus | 12 | 0 |
| Notification suspendue, pages retenues¹ | 144 | 0 |
| Processus PDF et canevas restants | 0 | 0 |

**Avec les notifications habituelles**, le changement de taille du volet finissait par détacher le lecteur. Pour isoler ce mécanisme, le second scénario ne transmet plus les notifications de taille du seul volet PDF après sa fermeture. L’éditeur et le reste de la page continuent de fonctionner.

**La fermeture libère maintenant le lecteur directement.** Elle retire les marques du PDF, interrompt les recherches et laisse une nouvelle lecture démarrer même si l’ancienne reste bloquée. Le document source et sa révision restent disponibles.

Un résultat reçu après fermeture provoquait aussi dix accès inutiles au texte des anciennes pages dans le test de reprise. Ce travail s’arrête avec le lecteur. La rétention concernait le dernier document ouvert. Les essais successifs ne montrent pas de pile de documents oubliés. Le contrôle Chromium de la PR vérifie la libération sur le vrai moteur PDF.

¹ Total des objets de page accessibles lors des douze contrôles. Quatre paires de démarrages par situation et trois cycles par navigateur. `d3f69e25` et `fcd081e8`. Voir `garde-0` et `garde-1`.

<a id="scindee"></a>

## Un tri par dessin dans la vue scindée

Dans le volet LaTeX, chaque page demandait toutes les notes du manuscrit. Pour numéroter chaque pastille, l’éditeur triait à nouveau les notes. Il gardait aussi les coordonnées d’anciennes citations après correction.

### Temps CPU du fil de rendu, en millisecondes

Le banc déclenche trois dessins sur 96 pages contenant 192 annotations. Dans le second cas, un commentaire différent est corrigé avant chaque dessin.

| Trois dessins | Avant | Après | Écart | Baisses |
| --- | ---: | ---: | ---: | ---: |
| Contenu identique | 709,3 | 84,2 | −88 % | 8/8 |
| Trois corrections | 611,1 | 78,9 | −87 % | 8/8 |

Les demandes de la liste passent de **288 à 3**. Dans les 32 sessions, les positions, couleurs, numéros et libellés concordent pour un même contenu. Les tailles de page et les notes sont simulées. Chromium exécute les modules livrés et calcule la mise en page. L’ouverture du PDF et le décodage initial sont hors mesure.

### Quand le volet se ferme

Un test distinct porte sur 120 pages. Avec 24 notes sur la même feuille et un surlignage sur une autre, le code sollicitait le texte 26 fois. Il le demande désormais une fois. Avec une note par feuille et des lectures bloquées, **4 lectures démarrent au lieu de 120**. Fermer le volet abandonne les 116 en attente. Au retour, les 120 pastilles réapparaissent.

Après 100 corrections d’un extrait, les tableaux de coordonnées encore joignables passent de **101 à 1 pendant la lecture et de 101 à 0 après fermeture**. La page reste montée. Sur un vrai PDF, deux cycles de fermeture et de réouverture rendent la pastille cliquable au même endroit et préservent le commentaire.

Voir les scénarios `scindee-editions`, `scindee-controle` et `volet-memoire-closed`. Huit paires par scénario, révisions `48a475cd` et `3301c28e`. La sonde de mémoire utilise des références faibles et deux collectes. Les essais CPU sont séparés.

<a id="integrite-notes"></a>

## Éviter qu’une note disparaisse

Le PDF compilé et l’éditeur LaTeX partagent les notes. Un premier dépôt dans un fichier encore absent pouvait passer inaperçu. Une lecture interrompue pouvait ensuite faire disparaître des notes jusqu’à l’écriture suivante.

| Situation reproduite | Comportement contrôlé |
| --- | --- |
| Première note pendant l’absence | Au retour, la date passe de zéro à la première valeur. Le lecteur relit les notes puis reprend sa veille légère. |
| Erreur 503 ou liste incomplète | La dernière version valide reste lisible. Une nouvelle lecture est possible à la même date. |
| Réponse tardive de SyncTeX | Les repères correspondent à la dernière compilation. La demande de révision attend le chargement valide. |
| Refus d’écriture | Le commentaire reste disponible. Il ne part pas dans le chat sans confirmation. |
| Deux champs différents | Une correction du texte et une couleur modifiée ailleurs peuvent être réunies si la seconde a été relue. |
| Deux modifications de la même note | Le serveur vérifie la version attendue sous verrou. Une copie périmée reçoit un conflit HTTP 409. |
| Fermeture de la source | Les pastilles retiennent la note et ses coordonnées. Les retirer ensemble libère ces deux objets après la sauvegarde. La mise en veille les préserve. |
| Perte de la confirmation | Répéter une modification déjà appliquée ou un retrait déjà effectué reste possible sans écrire deux fois. |

### Jusqu’où va la protection

Le contrôle au moment de l’écriture porte sur la note PDF ciblée par l’éditeur. Une note voisine peut évoluer pendant l’opération. Un retrait en conflit reste en attente. Il faut alors vérifier les deux versions, car une nouvelle tentative avec la même version d’origine échoue encore.

[latex_annotations_sync.test.mts](../../../gallery/tests/unit/latex_annotations_sync.test.mts), [pdf_tex_notes.test.mts](../../../gallery/tests/unit/pdf_tex_notes.test.mts), [pdf_performance.spec.ts](../../../gallery/tests/e2e/pdf_performance.spec.ts), [annotation_rounds.spec.ts](../../../gallery/tests/e2e/annotation_rounds.spec.ts) et [http_smoke.rs](../../../rust/crates/atelier-gallery/tests/http_smoke.rs). Les tests de concurrence couvrent les fichiers de projet et le stockage partagé de Zotero. Chaque emplacement reçoit deux écritures concurrentes sur la même note.

<a id="retour-source"></a>

## Ce que laissent cent corrections d’un extrait

Un PDF issu du studio LaTeX peut être ouvert dans son propre onglet. Dans cet essai, une note vient du PDF et une du texte. Cent corrections changent la casse de la citation sans la déplacer. Les deux notes doivent survivre à un aller-retour dans le navigateur.

| Objets encore accessibles | Départ | 1ᵉʳ correctif | 2ᵉ correctif |
| --- | ---: | ---: | ---: |
| Au retour, coordonnées des citations | 101 | 1 | 1 |
| Au retour, lignes dans le volet | 2 | 2 | 2 |
| Après fermeture, coordonnées | 101 | 0 | 0 |
| Après fermeture, lignes dans le volet | 2 | 0 | 0 |
| Après fermeture, index du manuscrit | 1 | 1 | 0 |

Le premier correctif ne garde que les notes en cours et ignore les réponses arrivées en retard. Le second libère aussi un index de caractères partagé par les recherches. Le test ajouté à la PR détecte cet index sur la version intermédiaire. Sur la révision testée, il passe dix fois dans Chromium. Les deux collectes forcées par relevé révèlent les objets toujours accessibles lorsque la fenêtre est retenue. Elles ne mesurent ni la mémoire physique ni le délai de restitution spontanée.

### Retrouver un passage dans le manuscrit

Le lecteur découpait le texte en lignes pour chaque citation. Il mémorise désormais les débuts de ligne avec le texte en cours puis cherche les positions par dichotomie. Chaque lot comprend 90 extraits trouvés et 30 replis sur la ligne indiquée par SyncTeX.

| 120 extraits, CPU | Avant, ms | Après, ms | Écart | Baisse |
| --- | ---: | ---: | ---: | ---: |
| 400 lignes | 3,32 | 1,09 | −67 % | 12/12 |
| 10 000 lignes | 58,40 | 12,44 | −79 % | 12/12 |

Sur 14 336 cas de comparaison, le texte et les positions obtenues sont identiques. Un test distinct vérifie les accents, les émojis, les fins de ligne Windows et la ligne vide après le dernier saut.

Voir `texnotes-back`, `texnotes-closed`, `ancrages-400` et `ancrages-10000`. Six démarrages Chromium par version, tous les ordres de `16d5a656`, `a88150bf` et `8208f369`. Réponses du service de notes et de SyncTeX simulées sur un PDF de deux pages. CPU du module chargé dans Node.js, index déjà prêt, douze paires alternées pour les deux dernières versions.

<a id="suite"></a>

## Ce que les tests prolongés ont révélé

Les contrôles du chat et des documents ont fait ressortir d’autres pertes de données possibles. La même PR contient les corrections et leurs tests.

### Word et documents issus de LibreOffice

Une suite étendue a montré que des retouches appliquées en lot et une par une pouvaient produire des résultats différents. Les coupes au même endroit et la renumérotation de légendes déjà déplacées étaient en cause.

Le moteur conserve les identifiants nécessaires à la relecture des opérations et vérifie la compatibilité des anciens journaux. Un test compare deux suppressions successives jusque dans le texte barré et le XML du document.

| Exploration Word hors suite ordinaire | Volume testé | Résultat |
| --- | --- | ---: |
| Lots comparés | 400 | Réussi |
| Gestes aléatoires sur deux formats | 10 000 | Réussi |
| Effacements explorés | 5 000 | Réussi |
| Scénarios de renvoi | 10 000 | Réussi |

### Carnets Jupyter et brouillons Markdown

Dans un carnet, une cellule pouvait être indiquée comme enregistrée avant l’accusé de réception. Une modification supplémentaire pouvait être écrasée. La saisie reste associée à sa version et une réponse tardive ne peut pas confirmer un nouveau texte.

Les contrôles du carnet utilisent un noyau Python et Matplotlib réels et vérifient le contenu sur disque. En Markdown, une ancienne sauvegarde de brouillon arrivée en retard ne doit plus remplacer la révision confirmée, y compris pendant une annulation.

Ces corrections concernent les chemins de sauvegarde et de reprise. Les chiffres de temps CPU du chat excluent Word, Jupyter et les serveurs de documents.

<a id="tests"></a>

## Contrôles de la révision 3301c28e

Les six contrôles GitHub ont réussi sur cette révision. La [campagne d’intégration](https://github.com/tofunori/atelier-studio/actions/runs/52074981409) couvre Linux, macOS, le simulateur iOS, Chromium et WebKit. [React Doctor](https://github.com/tofunori/atelier-studio/actions/runs/52074981434) a son propre contrôle, configuré en mode informatif. Sa réussite n’implique pas l’absence de diagnostics.

| Périmètre | Vérification et résultat |
| --- | --- |
| Interface | **4 402 réussites** sur 413 fichiers. Relance complète avec Node 24 et les délais habituels. |
| Rust | **3 591 réussites** dans le workspace Rust sous Linux. Neuf tests ignorés par défaut, dont sept validés séparément. |
| Galerie | 1 360 tests JavaScript et 10 tests Python, 368 comparaisons et 112 vérifications de parité. |
| Galerie sur GitHub | **1 440 réussites** sous Chromium et WebKit. Un scénario de saisie avec composition est réservé à Chromium. |
| Navigation locale | 851 parcours Chromium de la galerie et 49 vérifications de carnets. |
| Rendu | 99 tests visuels sur macOS. Sous Linux, 13 captures identiques sur 14. Sur la dernière, mêmes 258 caractères et lignes, déplacement horizontal inférieur à 0,1 pixel. |
| Contrats | Vérification TypeScript complète, 52 tests de protocole, 56 tests de relance et 4 contrôles de sécurité, dont la signature avec clé jetable. |

### Échecs et exclusions

Lors d’une exécution en parallèle avec les bancs, 12 tests d’interface ont échoué. La suite complète a ensuite réussi avec les navigateurs isolés. Un autre essai a signalé une anomalie de défilement du PDF. Le test comptait une durée initiale parfois négative. Avec deux images comme bornes, il réussit 10 fois et rejette les deux témoins sans accélération. Le seuil est inchangé.

Deux tests réseau facultatifs restent ignorés sous Linux. Le proxy refuse les requêtes à example.com et Crossref. Les deux scénarios OpenCode exigent un catalogue étendu ou un accès authentifié. Des essais séparés ont couvert les quatre explorations Word, le téléchargement Tectonic et deux tests du trousseau sous Linux avec un service isolé et des identifiants fictifs.

Les suites locales et distantes se recouvrent. Les additionner reviendrait à compter plusieurs fois les mêmes comportements.

<a id="garde"></a>

## Détecter les régressions

Le banc de la CI mesure le temps processeur cumulé de Chromium. Les vérifications qui bloquent la PR portent sur la fidélité du texte, le nombre de nœuds déplacés et le tas JavaScript conservé. Les seuils fixes de vitesse seraient sensibles à la charge de l’exécuteur.

| Vérification locale | Résultat | Référence |
| --- | ---: | ---: |
| Texte du flux et réponse finale | Concordants | Texte du test |
| Mots animés au maximum | 40 | 40 |
| Nœuds ajoutés puis retirés | 1 373 de chaque | 2 185 de chaque |
| Surcroît de tas après collecte | 1,96 Mio | Flux de 6 s |
| Modules de l’interface | 630 analysés | Aucun cycle statique |
| Chargement JS et CSS | 2 417 319 octets | 2 503 113 octets |
| Fichier JavaScript initial | 898 Ko | 912 Ko |

### À revoir en priorité sur le matériel cible

1. **Fluidité en cours de réponse.** Comparer la saisie, la relecture et les fils annotés dans WKWebView, avec et sans réduction des animations, sur batterie et à haute fréquence de rafraîchissement.
2. **Coût des retours dans les PDF.** Refaire le parcours illustré sur un Mac et vérifier le délai de réouverture et la sélection après mise en veille. Observer séparément les processus web et graphiques.
3. **Mémoire résiduelle.** Répéter les ouvertures après mise en arrière-plan. Relever la mémoire avec Instruments, sans laisser l’inspecteur réseau ouvert durant les mesures principales.

La [fiche de recette](recette-native.csv) regroupe 21 parcours sur Mac et iPhone. L’environnement Linux ne permet pas de construire, lancer et contrôler le processus d’un bundle macOS natif. La recette sur Mac et iPhone physiques reste nécessaire avant diffusion.

<a id="methode"></a>

## Méthode et sources

Le point de départ est [e797dc68](https://github.com/tofunori/atelier-studio/tree/e797dc6862931bc53561df75e121992a1efb63ef), déjà dans la PR. Pour les comparaisons principales, la colonne « Après » correspond à [3301c28e](https://github.com/tofunori/atelier-studio/tree/3301c28ea4acdb51a3218a52e2cf61cb87d7302d). Des séries ciblées isolent aussi des corrections intermédiaires. Les légendes et le champ `ids` de chaque [série](donnees/mesures.json) précisent les révisions correspondantes.

### Protocole

- **Chat.** Même application de production, serveur WebSocket simulé et 2 000 événements synthétiques. Versions alternées par paire, avec un nouveau Chromium à chaque essai. Le coût CPU est la différence entre deux lectures de `SystemInfo.getProcessInfo`, sans profilage du processeur. La liste de processus doit rester la même.
- **Charge.** Affinité du navigateur et du banc limitée à trois processeurs logiques pour les mesures principales, à un ou deux pour les frappes sous contrainte. Les autres essais navigateur sont suspendus. Les ralentissements de la machine partagée restent possibles.
- **PDF.** Serveur galerie Rust identique, clients des deux révisions, bibliothèque simulée, fichiers locaux. Le parcours principal utilise un seul processeur logique. La PSS lue dans `/proc` répartit les pages partagées entre processus. Un Mio représente 1 048 576 octets.
- **Calcul.** L’écart relatif est calculé entre les deux médianes avant arrondi. Les centiles utilisent le rang supérieur. Les contrôles de fin de flux comparent les mots et leur ordre après normalisation des blancs.

### Accès au code

| Chat | Documents |
| --- | --- |
| [Streaming et fin de réponse](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/chat/useSmoothedStream.ts) | [Reprise des lecteurs](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/biblio/readerSleep.ts) |
| [Présence à l’écran](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/chat/useStreamVisibility.ts) | [Cycle de vie PDF.js](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/src/browser/pdf_runtime.ts) |
| [Mots animés](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/chat/wordFade.tsx) | [Aperçus LaTeX](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/src/studio/features/latex/pdf_loads.ts) |

Le [guide de revue](revue.md) situe les 120 commits complémentaires. Le [guide pratique](README.md) indique comment consulter les mesures et rejouer les contrôles ciblés. Les contrôles de la PR sont disponibles dans le [banc du chat](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/scripts/bench/chat_stream_bench.mts) et les [tests du lecteur](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/tests/e2e/pdf_performance.spec.ts).

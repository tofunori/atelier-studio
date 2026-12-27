# Première campagne · protection des données, reprise et performances

[Accueil et commandes](README.md) · [Actions de l’audit](suivi.csv) · [Complément chat, PDF et LaTeX](chat-pdf.md)

Mesures du 26 décembre 2026. L’[audit de départ](https://github.com/tofunori/atelier-studio/tree/437e9960bf793c1d48da7b768d0db0429250be3e)
précède l’intégration de la base `c7df5084`. Cette première passe s’arrête à
[`e797dc68`](https://github.com/tofunori/atelier-studio/tree/e797dc6862931bc53561df75e121992a1efb63ef).
Les essais comparent des révisions **par sous-système** sur des données synthétiques sous Linux.
Ils précèdent les 120 commits du complément. Pour comparer le chat et la fermeture des PDF,
utiliser les [séries suivantes](chat-pdf.md#chat). Pour les résultats Word, distinguer la
mémoire résidente du serveur Rust de celle de la page web.

| Parcours mesuré | Départ | Après correction |
|---|---:|---:|
| Word · 144 fichiers retouchés, mémoire serveur au repos | 604 Mio | 85 à 100 Mio |
| Word · annulation, médiane sur 384 actions | 43,4 ms | 11,7 ms |
| Zotero · 40 000 références après une révision du catalogue | 52,1 Mio | 29,3 Mio |
| Huit PDF masqués pendant 310 s, part mémoire des processus de rendu | 401 Mio | 225 Mio |
| LaTeX · tas JS supplémentaire après fermeture de la révision | 17,4 Mio | 0,3 Mio |
| Réponse IA · tâches de plus de 50 ms pendant la frappe | 32 | 14 |

### Les trois points à retenir

1. **Les sauvegardes ont été mises en échec volontairement.** Dans 10 000 paires d’écritures concurrentes, une seule modification a été acceptée par paire et le contenu relu lui correspondait.
2. **La contrepartie est mesurable.** Un PDF endormi doit parfois se rouvrir. Le 95ᵉ centile des délais de frappe a augmenté dans une série, malgré une baisse de la médiane.
3. **Les contrôles portent sur des périmètres différents.** Les chiffres du serveur, du tas JavaScript et des processus de rendu ne s’additionnent pas.

Le [suivi initial](suivi.csv) recense 28 actions. Au 26 décembre, 15 ont été vérifiées en laboratoire, 6 demandent une recette et 7 sont partielles. Le [guide](README.md) distingue les vérifications ultérieures.

## Quand une sauvegarde peut-elle fermer la fenêtre ?

Le reçu doit concerner le bon document, la bonne session et la dernière révision. Une frappe postérieure invalide le reçu précédent. L’hôte interroge les éditeurs avant de quitter, de recharger ou d’installer une mise à jour.

### Deux écritures à partir du même état

Chaque paire part de la même version et contient deux contenus différents. Un premier lot passe par un seul serveur et le second par deux serveurs visant le même projet. Le protocole relit la valeur gagnante après les deux réponses.

| Opération | Paires | Écritures vérifiées | Conflits |
|---|---:|---:|---:|
| Texte et code | 2 000 | 2 000 | 2 000 |
| Figure SVG et calque | 2 000 | 2 000 | 2 000 |
| Brouillon | 2 000 | 2 000 | 2 000 |
| Notes | 2 000 | 2 000 | 2 000 |
| Tableau | 2 000 | 2 000 | 2 000 |

### Cas qui changeaient le contenu

- **Texte ancien.** Si le décodage UTF-8 n’est pas sûr, Atelier refuse la réécriture destructive. Les éditeurs conservent les marques d’encodage et les fins de ligne prises en charge.
- **Sélection prolongée.** Code, Markdown et LaTeX conservent une restauration différée même si la sélection empêche encore son affichage.
- **Fichiers temporaires.** Le nettoyage vérifie leur provenance. Les contrôles de figure distinguent le SVG et son calque et refusent une confirmation incomplète.

**Limite** · Les verrous protègent les écritures coordonnées par Atelier. Un autre logiciel peut écrire entre la vérification et le remplacement. Un ancien client dépourvu de révision offre moins de garanties.

Voir les [tests HTTP de la galerie](../../../rust/crates/atelier-gallery/tests/http_smoke.rs).

## Supprimer le bon chat, sans perdre la suite

Une suppression associe la sélection visible, l’enregistrement du catalogue et le retrait de l’historique. La relecture indépendante a révélé une quatrième étape importante, le traitement des messages encore en file.

| Incident reproduit | Comportement attendu après correction |
|---|---|
| Sélection masquée par un filtre ou clavier dans un autre champ | Le raccourci respecte la liste active et sa sélection visible. Une confirmation refusée ou indisponible annule le geste. |
| Lecture du catalogue impossible | La réponse signale l’erreur. Une liste vide ne tient plus lieu de résultat valide. |
| Échec de la transaction du catalogue | Le journal, les widgets et les liens avec les enfants restent intacts. Les enfants gardent leur contenu quand le retrait réussit. |
| Coupure pendant la suppression | La saisie et les renvois automatiques du fil sont suspendus. À la reprise, le catalogue permet de déterminer la suite sans rejouer la suppression. |
| Le chat réapparaît, puis son retrait aboutit tardivement | La file reste en pause même après redémarrage. Le texte récent revient au champ d’accueil du même projet. |

### Comment les erreurs ont été reproduites

Le test Rust rend le verrou du catalogue inutilisable, tente un renommage et une suppression, puis vérifie le disque, les widgets et les liens. Après réparation et réouverture, le parent a disparu et l’enfant est intact. L’interface a échoué sur cinq cas avant la dernière correction. Ils couvrent la deuxième coupure, le refus d’envoi, la relance, le retrait en cours de fermeture et un catalogue inchangé. Tous passent avec le vrai stockage de brouillons et une connexion simulée.

**Limite** · Si une réponse était en cours, son arrêt peut précéder le refus du catalogue. Après une suppression acceptée, une erreur d’effacement du journal est signalée. Le retrait de la liste ne suffit donc pas à prouver l’effacement physique.

**Traces** · Voir 64b1f68a, 6824d657, 5d13f681 et e797dc68, ainsi que les tests de conversations hors ligne et de cartes IA.

## Word · mémoire après 144 documents

Douze lots de douze fichiers Word ont été modifiés par le serveur Rust optimisé. Chaque fichier contient 350 paragraphes et une image de 400 × 400 pixels. Une sonde relève la mémoire résidente du serveur 20 secondes après le dernier lot. Une dernière interrogation compte les sessions encore réutilisables.

| Version du moteur | Sessions | Mémoire résidente | Pic observé |
|---|---:|---:|---:|
| Référence de l’audit | 144 | 604,3 Mio | 605,5 Mio |
| Correction, série 1 | 8 | 92,7 Mio | 96,7 Mio |
| Correction, série 2 | 8 | 100,1 Mio | 101,3 Mio |
| Dernière compilation de la galerie | 8 | 85,2 Mio | 88,6 Mio |

### Pourquoi la mémoire baisse

Les sessions récemment utilisées restent disponibles. Au-delà de cinq secondes d’inactivité, le serveur applique au cache des sessions propres un budget de huit entrées et de 64 Mio estimés. Il peut libérer les sessions propres après cinq minutes. Les sessions occupées, modifiées ou à récupérer restent protégées. Un reçu léger permet de reprendre une révision si le fichier n’a pas changé.

**Contrôle du contenu** · Un lecteur indépendant a vérifié les ZIP et le texte des 50 400 paragraphes de chacun des quatre lots. Un autre essai sur 24 documents par version a été prolongé 31 minutes. Les 8 400 paragraphes de chaque série sont restés identiques aux valeurs attendues.

**Limite** · Les 64 Mio sont une estimation du cache. Les fichiers actifs, les bibliothèques et l’allocateur expliquent que la mémoire résidente du processus dépasse cette valeur.

## Word · saisie, citations et annulation

Le test local mesure les allers-retours HTTP de six séries par version sur un document illustré de 1 300 paragraphes. Les séries représentent 960 opérations par version. Le 95ᵉ centile donne le délai sous lequel se terminent 95 % des opérations. Il reste sensible à la charge de la machine.

| Action | Nombre par version | Médiane avant → après | 95ᵉ centile avant → après |
|---|---:|---:|---:|
| Modification | 192 | 35,1 → 31,0 ms | 246,8 → 194,6 ms |
| Écriture du fichier | 192 | 99,3 → 82,8 ms | 503,8 → 288,0 ms |
| Annulation | 384 | 43,4 → 11,7 ms | 158,0 → 35,8 ms |
| Rétablissement | 192 | 49,4 → 12,6 ms | 184,6 → 38,9 ms |

### Trois gains distincts

- **Historique.** Sur un état isolé de 64 Mio, la pointe d’allocations pour la lecture passe d’environ 128 à 64 Mio. Le moteur conserve un journal incomplet pour la récupération et contrôle la copie avant de la publier.
- **Pagination.** Une chaîne de 10 000 références sur 304 pages déclenchait 3 039 696 lectures. Le cache ramène ce nombre à 19 998. La médiane sur cinq essais passe de 228,8 à 8,4 ms. Sur 3 000 documents comparés, les 729 232 blocs et 129 724 pages gardent leurs découpes, décalages et sections.
- **Citations.** Les recherches, modifications et annulations sont ordonnées, y compris quand une réponse tarde. Pour copier une sélection longue, le gestionnaire passe de 51,4 à 10,7 ms sur le document de 326 pages.

**Limite** · Une écriture a duré 1,33 seconde après correction, contre 1,17 seconde au maximum avant. Le temps de saisie affiché, le temps serveur et la durabilité du fichier sont trois mesures différentes.

## Zotero · les fiches et la bibliothèque

Le cache des fiches détaillées conserve jusqu’à 64 entrées dans une enveloppe estimée de 8 Mio. Les références déjà connues sont partagées entre les vues. Un changement de connexion invalide les données correspondantes.

### Références encore accessibles après collecte

| Étape de la bibliothèque de 40 000 références | Avant | Après |
|---|---:|---:|
| Première ouverture | 31,04 Mio | 29,29 Mio |
| Une seule notice corrigée | 52,13 Mio | 29,32 Mio |
| Deuxième correction | 52,13 Mio | 29,33 Mio |
| Après recherche | 62,46 Mio | 39,68 Mio |
| Liste vidée | 8,19 Mio | 8,19 Mio |

Sur 1 000 fiches de 64 Kio, la sonde retrouve **63 objets** après un premier passage et encore 63 après le second. Une fois la liste vidée et la connexion retirée, elle n’en retrouve aucun. La version de départ retenait les 1 000 objets. Une fiche évincée demande une nouvelle lecture.

### Temps de recherche et mémoire du moteur

- Dans Chromium, filtrer 20 000 références demande 36,1 ms de script en médiane, contre 67,3 ms initialement. Les 150 000 résultats du test de volume s’affichent dans le modèle sans déclencher l’ancienne erreur de pile.
- Le serveur a indexé 1 000 notices et 16 pièces de 1 Mio. Le pic des allocations Rust passe de 20,17 à 8,17 Mio pendant l’indexation et de 15,18 à 4,18 Mio pendant les recherches. Les allocations internes de SQLite peuvent échapper à ce compteur.

**Périmètre** · Les essais utilisent des notices et pièces synthétiques. La bibliothèque personnelle et le processus de l’application Zotero sont hors mesure. Une bibliothèque complète, ses fichiers et ses PDF peuvent largement dépasser 8 Mio.

Voir les [tests du cache](../../../src/components/biblio/store.test.ts) et les [tests du catalogue Rust](../../../rust/crates/atelier-zotero/tests/bibliotheque.rs).

## PDF · libérer les lecteurs masqués

La sonde ouvre huit lecteurs dans une bibliothèque synthétique de 5 000 références, masque tous les lecteurs, puis revient sur certains documents. Elle mesure les processus de rendu de Chromium. La mémoire proportionnelle, ou PSS, attribue à chaque processus sa part des pages mémoire partagées.

| État de la série corrigée | Workers PDF | Images en mémoire | PSS du rendu |
|---|---:|---:|---:|
| Huit lecteurs ouverts | 8 | 6,60 Mpx | 420,1 Mio |
| Tous masqués depuis 65 s | 2 | 0 Mpx | 249,2 Mio |
| Tous masqués depuis 310 s | 0 | 0 Mpx | 225,3 Mio |
| Après fermeture et repos | 0 | 0 Mpx | 233,9 Mio |

### Ce que le test ne permet pas de conclure

La version de départ gardait huit workers et 8,24 millions de pixels après 310 secondes. Après fermeture complète et repos, elle descendait toutefois à **211,3 Mio**, sous les 233,9 Mio de la série corrigée. L’ordre des parcours et le nombre de réouvertures diffèrent. Le gain est établi pour les lecteurs masqués. Le bénéfice après fermeture complète reste à confirmer.

Entre le cinquième et le vingtième cycle, le tas JavaScript passe de 22,35 à 22,50 Mio. Le nombre de nœuds reste à 1 934 et celui des écouteurs à 1 064. La PSS progresse de 202 à 221 Mio. Ce contraste justifie une mesure native des surfaces graphiques et de l’allocateur.

**À vérifier** · Rouvrir les huit PDF sur le Mac avec des notes, une sélection et un zoom différents. Mesurer le temps jusqu’à la première page utilisable et contrôler la position de lecture.

## PDF · la recherche fait des compromis

L’index conserve les fragments utiles à la recherche. Les coordonnées détaillées d’un passage sont recréées quand le lecteur les demande. Le cache réduit encore son empreinte pendant la veille.

### Un livre de 300 pages dans Chromium

| Recherche | Avant | Après |
|---|---:|---:|
| Expression absente, premier passage | 2 835 ms | 1 499 ms |
| Même expression, second passage | 205 ms | 36 ms |
| Passage approché | 26 ms | 61 ms |
| Passage exact | 16 ms | 19 ms |
| Première recherche textuelle | 545 ms | 352 ms |
| Deuxième recherche textuelle | 211 ms | 142 ms |
| Parcours complet | **3 963 ms** | **2 136 ms** |

Chaque ligne donne la médiane de cinq essais. La dernière est calculée sur les durées totales de chaque essai. Le parcours s’accélère de 46 %. La recherche approchée isolée demande 35 ms de plus. Une comparaison de 10 000 cas retrouve 2 523 correspondances exactes, 4 454 approchées et 3 023 absences, sans divergence entre les deux versions.

### Un second test sur 600 pages simulées

La consommation supplémentaire du tas JS après la deuxième recherche passe de 140,7 Mio à environ 10,6 Mio dans le banc comparatif. Les 600 sélections suivantes réutilisent les mêmes lectures et restent sous 11 Mio dans cette série. Le contrôle automatique impose moins de 24 Mio en activité et moins de 8 Mio après la mise en veille.

**Décision** · Garder le cache borné, puis mesurer la réouverture et les renvois fréquents. Un préchargement plus large ne se justifierait que si les attentes courtes perturbent la lecture sur le matériel cible.

## LaTeX · conserver la dernière sortie utilisable

Une compilation peut produire une page avant de rencontrer une erreur. Réutiliser cette sortie partielle risque de remplacer le dernier PDF lisible et de désynchroniser les renvois vers les chapitres.

### Test sur un vrai projet TeX Live

Le projet comprend un document principal et un chapitre inclus. Le test compile une version correcte, introduit une erreur après la première page, puis répare le chapitre. Les renvois sont interrogés à chaque étape.

| Étape | PDF et SyncTeX | Renvoi vers la source |
|---|---|---|
| Première compilation | Paire enregistrée et lisible | Page 2, chapitre, ligne 5 |
| Erreur dans le chapitre | Deux empreintes inchangées | Page 2, chapitre, ligne 5 |
| Compilation réparée | Nouvelle paire utilisable | Page 2, chapitre, ligne 5 |

### Une interruption différente

Un second contrôle simule 50 sorties incomplètes. Il part d’un PDF de 120 pages et de son fichier de renvois. À la fin, une seule copie de secours identifiable subsiste. Poppler et pypdf en mode strict ont tous deux relu les 120 pages. Le diagnostic indique l’emplacement de la copie récupérable.

Les tests de l’éditeur couvrent aussi la frappe pendant une compilation, le retour tardif d’un renvoi SyncTeX, le rétablissement du suivi après un double-clic et l’annulation d’une requête. Les réponses anciennes ne doivent pas déplacer une sélection plus récente.

**Limite** · Le contrôle de sortie vérifie notamment l’en-tête et la fin du PDF. Un fichier endommagé à l’intérieur peut conserver ces deux marqueurs. Annuler la requête du navigateur ne garantit pas l’arrêt immédiat du compilateur.

## LaTeX · mémoire et synchronisation

### Quarante cycles de révision

Le module de révision reçoit un lecteur simulé de 600 pages. Chaque cycle parcourt 596 pages, ferme la révision puis force une collecte. Les 23 840 lectures servent à repérer un cache qui continuerait à grossir.

| Mesure après fermeture | Tas JS supplémentaire |
|---|---:|
| Ancien module, un parcours | 17,36 Mio |
| Module corrigé, premier cycle | 0,32 Mio |
| Dixième cycle | 0,51 Mio |
| Vingtième cycle | 0,51 Mio |
| Quarantième cycle | 0,53 Mio |

L’ancien module gardait aussi 9,43 Mio de tampons. Après correction, leur empreinte revient près du point de départ. La variation du tas entre les cycles 10 et 40 reste inférieure à 0,03 Mio. Le banc isole les données de révision et exclut le moteur graphique du lecteur.

### Un seul arbre SyncTeX pour quatre demandes

Sur un document synthétique compilé de 240 pages et 330 021 nœuds, la taille d’un nœud passe de 144 à 88 octets. Avec quatre demandes simultanées, les appelants réutilisent le même arbre. La médiane des pics mémoire du processus de mesure passe de 507 à 171 Mio sur trois essais. Les 1 000 résultats comparés concordent.

Le cache vise quatre entrées et 96 Mio estimés. Les limites de décodage portent aussi sur les lignes, les octets décompressés et le nombre de nœuds. Un fichier dépassant la limite de 128 Mio reste coûteux à vérifier une première fois. Les dix tentatives suivantes passent de 7,5–10,3 s à moins de 0,04 ms au total. Son remplacement relance la lecture.

**Limite** · Le budget du cache ne plafonne ni les données nécessaires au premier décodage, ni le compilateur TeX, ni la mémoire totale de l’application.

## Réponses IA · le coût pendant la frappe

Une page Chromium reçoit 2 000 événements historiques puis une réponse émise en 18 fragments. Le banc simule des touches pendant la réponse. Il mesure le délai entre l’événement clavier et le deuxième rappel d’affichage du navigateur. Ce délai donne un indicateur de fluidité et ne mesure pas directement le temps jusqu’au pixel visible.

| Dix essais par version sur deux cœurs | Départ | Correction |
|---|---:|---:|
| Tâches de plus de 50 ms, médiane | 32 | 14 |
| Temps de recalcul des styles | 2,57 s | 1,25 s |
| Temps de script | 1,04 s | 1,36 s |
| CPU totale du navigateur | 8,53 s | 8,96 s |
| Frappes simulées | 238 | 244 |
| Délai médian | 54 ms | 38 ms |
| 95ᵉ centile du délai | 186 ms | 207 ms |

Les animations concernent les 40 derniers mots des paragraphes simples. La réponse finale est exacte dans les 20 essais. Le calcul des styles coûte moins cher et le script en coûte davantage. Les mesures de CPU totale se chevauchent.

### Contre-épreuve sur un seul cœur

La seconde série limite Chromium à un processeur logique partagé. Sur **20 paires** en ordre alterné, la CPU médiane passe de 5,48 à 5,99 s et le nombre médian de tâches longues de 43 à 28,5. Le délai médian passe de 127 à 82 ms. Le 95ᵉ centile passe de 663 à 595 ms. La réponse finale correspond au texte envoyé dans 40 essais sur 40. Le nombre de tâches longues baisse dans 28 paires sur 30 au total. La CPU augmente dans 17 paires sur 30.

**Limite de cette première campagne** · Le nombre de tâches longues et la consommation CPU n’évoluent pas toujours dans le même sens. Les [mesures de saisie ultérieures](chat-pdf.md#clavier) utilisent un flux différent. La priorité est de mesurer la saisie sur Mac avec les animations système, une réponse longue, un PDF visible et un retour au bas du fil.

## Continuité des conversations et sécurité

### Reprise après coupure

Une génération identifie l’historique. Le curseur de reprise doit appartenir à la bonne génération et correspondre à l’événement attendu. Une divergence impose la relecture de l’instantané complet. La simulation TypeScript et le moteur Rust conservent les numéros déjà reçus autour d’un trou.

Les cartes de mémoire, de spécialiste et de widget réservent leurs numéros avec le flux principal. Le test retarde l’écriture du premier événement jusqu’après les trois cartes. La relecture restitue 1, 2, 3 et 4 et le prochain numéro vaut 5. Un journal rendu inaccessible ne provoque aucune annonce de carte sur le bus.

Le traitement des API distingue une fin de journal interrompue d’une corruption interne et regroupe les lignes d’un même événement SSE. Le budget de transport vaut 1 Mio par défaut. Le dépassement produit une erreur explicite sans amputer l’historique. Ce plafond n’est pas adapté automatiquement à chaque modèle.

### Distribution et client iOS

| Zone | Contrôle ajouté | Vérification restante |
|---|---|---|
| Clé de mise à jour | Signature dans un travail séparé. Actions externes épinglées. Absence des variables vérifiée pendant la compilation. | Exécuter la chaîne sur un canal de recette autorisé. |
| Paquets | Contrôle des architectures attendues, des archives et des signatures avant publication. | Installer une vraie mise à jour de recette sur les architectures distribuées. |
| iOS | Analyse étendue à Swift, aux droits et aux fichiers de configuration. Les diagnostics ne reproduisent pas les valeurs. | Examiner les droits effectifs sur appareil et la synchronisation réelle. |

**Périmètre** · Aucune vraie clé n’a été demandée ou utilisée pendant les essais. Aucun paquet n’a été publié. La cartographie complète des données transmises aux fournisseurs IA reste ouverte.

## Architecture et contrôles permanents

À la fin de cette campagne, la branche contient 66 commits et touche 300 fichiers, dont 43 ressources de galerie générées ou remplacées. Cette taille justifie une revue par domaine avant toute fusion.

### Ce qui a été extrait

- **Interface.** Les onglets de documents, la réception des historiques, l’indexation des conversations et plusieurs responsabilités de discussion sont séparés. L’audit comptait 5 348 lignes dans App.tsx. La base intégrée en compte 5 354 et la révision `e797dc68` en compte 4 937. Le complément aboutit à 4 945 lignes sur `3301c28e`. La gestion des envois et des transitions de fenêtre reste importante.
- **Rust.** La reprise des historiques, les verrous d’écriture, les sessions Word et le cache SyncTeX ont des modules dédiés. Les changements de réglages du connecteur sont sérialisés et les révocations sont prises en compte.
- **Protocoles.** Les trois commandes du noyau manquantes sont désormais déclarées. La comparaison locale donne 182 noms déclarés et 182 traités, sans doublon. L’inventaire reste manuel.

### Seuils et contrôles de non-régression

| Domaine | Critère contrôlé |
|---|---|
| Imports | Aucun cycle de valeurs statiques détecté dans 620 modules de src. Les imports dynamiques et les types sont hors périmètre. |
| Chargement | 13 fichiers JS et CSS pour 2 398 296 octets bruts, sous le seuil de 2 503 113 octets. Le contrôle inclut les préchargements du HTML. |
| Flux IA | Texte en direct et final identique, 40 mots animés et 1,92 Mio de tas supplémentaire après collecte sur le dernier essai. |
| Historique et PDF | Comparaison de la restitution complète, budget de mémoire résiduelle et recherche sur 600 pages. |

**Travaux encore ouverts à cette date** · Extraire la file d’envoi derrière des tests de reprise et générer les contrats de communication depuis une seule déclaration. Mesurer chaque extraction sur les parcours concernés pour éviter de déplacer une régression.

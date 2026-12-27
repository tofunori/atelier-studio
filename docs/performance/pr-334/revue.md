# Guide de revue du chat et des documents

[PR 334](https://github.com/tofunori/atelier-studio/pull/334) · [Différence entre e797dc68 et 3301c28e](https://github.com/tofunori/atelier-studio/compare/e797dc6862931bc53561df75e121992a1efb63ef...3301c28ea4acdb51a3218a52e2cf61cb87d7302d) · [Vérifications](https://github.com/tofunori/atelier-studio/pull/334/checks)

Les 120 révisions du complément sont classées par sujet principal. Les liens de code et de test ouvrent les fichiers de 3301c28e, afin de relire les corrections dans leur état final. Les liens de révision donnent accès à leur évolution. Certains changements concernent plusieurs parcours.

[Accueil et commandes](README.md) · [Mesures par scénario](chat-pdf.md) · [Actions de la première campagne](suivi.csv)

Chaque section propose une manipulation sur des copies de test. La colonne « Ordre » suit la chronologie globale du complément. Pour une vérification actuelle, ouvrir le même chemin dans le checkout en cours et examiner les changements depuis la révision citée.

## Temps CPU du flux

Comparer une réponse longue, le code, les tableaux et les formules. Vérifier le contenu final et la reprise au premier plan avec ou sans fondu.

**Code** · [useSmoothedStream.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/chat/useSmoothedStream.ts) · [useStreamVisibility.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/chat/useStreamVisibility.ts) · [streamCoalesce.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/lib/streamCoalesce.ts) · [md.tsx](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/chat/md.tsx)

**Tests** · [useSmoothedStream.test.tsx](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/chat/useSmoothedStream.test.tsx) · [streamCoalesce.test.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/lib/streamCoalesce.test.ts)

| Ordre | Révision | Objet |
| ---: | --- | --- |
| 5 | [83a10e43](https://github.com/tofunori/atelier-studio/commit/83a10e4345de1ce1688f0629a1f3ecb0a2dc88c1) | Limiter les animations et le travail du chat à ce qui est visible |
| 6 | [c9138610](https://github.com/tofunori/atelier-studio/commit/c91386104be2a5c90fdc9ccd4dbfa9bbdf43a060) | Éviter les mesures de saisie et lectures répétées du fil sans changement |
| 8 | [d4ca2b38](https://github.com/tofunori/atelier-studio/commit/d4ca2b38f65d493e5663f39db693ac8494090191) | Garder les mots stables et suspendre le fondu dès que la fin quitte l’écran |
| 20 | [19cd9078](https://github.com/tofunori/atelier-studio/commit/19cd9078773f663eb7391d24cf2afdb7e8748d08) | Éviter les éléments de fondu dans le chat et la pensée lorsque le mouvement est réduit |
| 24 | [646b2daf](https://github.com/tofunori/atelier-studio/commit/646b2daf210f2ecec15c5b48645713883bb7fdff) | Limiter le travail de découpage du Markdown pendant les réponses longues |
| 26 | [7b39f750](https://github.com/tofunori/atelier-studio/commit/7b39f750a6fbcb590d1a335c9958bd3e0345546c) | Rattraper le fil au retour sans retaper les réponses et regrouper les fragments hors champ dans tous les modes |
| 47 | [e6610304](https://github.com/tofunori/atelier-studio/commit/e6610304027f372a7bd3d2aceb4f2d0b25728f29) | Publier le texte lissé en une seule mise à jour et isoler le témoin d’activité du chat |
| 48 | [e47f893d](https://github.com/tofunori/atelier-studio/commit/e47f893d6eae375ba48475cb821ba1dab47d6d7e) | Réutiliser les formules KaTeX inchangées dans la réponse en cours de rédaction |
| 51 | [71e60603](https://github.com/tofunori/atelier-studio/commit/71e60603caca1ff181d17eb2c5dcbf9b9b7b6890) | Conserver le code déjà coloré entre les fragments et copier aussi le texte en attente |
| 52 | [ce2f7b0f](https://github.com/tofunori/atelier-studio/commit/ce2f7b0f64c321c53b6c8fb54f75b38dbde2fbea) | Garder les listes et les colonnes stables jusqu’au dernier mot du tour |
| 53 | [a9f92b3a](https://github.com/tofunori/atelier-studio/commit/a9f92b3a26a681e2f6a55cb8449f462e6c76df19) | Reconnaître les tableaux de texte simple pendant le flux et calculer leur disposition dès l’en-tête |
| 67 | [28051629](https://github.com/tofunori/atelier-studio/commit/28051629438e8985624d7b62b9e89d8458b5074d) | Garder chaque réponse sur sa ligne lorsque deux tours du chat écrivent en même temps |
| 68 | [bb039bd2](https://github.com/tofunori/atelier-studio/commit/bb039bd24bad70eeb8927cc8f800f89ecf5bb993) | Suspendre la frappe du chat dans une fenêtre masquée et détacher les pensées repliées |
| 69 | [ca6e39df](https://github.com/tofunori/atelier-studio/commit/ca6e39df204ff621ec60273c01a432f9d844fdba) | Appliquer le lot en attente avant le retour du chat et limiter chaque file suspendue à 256 fragments |
| 78 | [671b9361](https://github.com/tofunori/atelier-studio/commit/671b93612a86fd1a4a82eb8285c75ba8eac0e9da) | Garder la prose déjà peinte entre deux paragraphes et mesurer la marge seulement en lecture manuelle |
| 82 | [663cd4f0](https://github.com/tofunori/atelier-studio/commit/663cd4f0cc6805dcae9c38b9e42113bf4ba02a27) | Suspendre la fin de la réponse si la fenêtre disparaît pendant le relais |
| 94 | [46321de6](https://github.com/tofunori/atelier-studio/commit/46321de6240f66046c2c7e993e7864f630e71d22) | Chat — alléger les listes et tableaux sans effacer le passage sélectionné |
| 104 | [51aa913b](https://github.com/tofunori/atelier-studio/commit/51aa913bf034dd4c5d215a9f9b72035ccf7d3144) | Chat — réutiliser les identités du fil pendant le flux et vérifier leur libération |

## Lecture et saisie

Remonter dans le fil, sélectionner une phrase et écrire pendant la réponse. Masquer le chat, puis revenir au passage choisi ou en fin de fil. Examiner aussi les repères et la molette.

**Code** · [ChatTimeline.tsx](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/chat/ChatTimeline.tsx) · [usePromptSize.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/chat/usePromptSize.ts) · [useChatHighlights.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/chat/useChatHighlights.ts) · [markRanges.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/lib/markRanges.ts)

**Tests** · [chat-defilement.spec.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/tests/visual/chat-defilement.spec.ts) · [ThreadChat.visibility.test.tsx](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/ThreadChat.visibility.test.tsx) · [markRanges.test.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/lib/markRanges.test.ts)

| Ordre | Révision | Objet |
| ---: | --- | --- |
| 7 | [4ce9681d](https://github.com/tofunori/atelier-studio/commit/4ce9681dc458897d4bdf44b09607e939c25c2b66) | Repérer les annotations par portions de texte sans deux index par caractère |
| 14 | [bec6e45f](https://github.com/tofunori/atelier-studio/commit/bec6e45fbdde6d9b3e6e422aa9d4bd4ce1b8fb3a) | Révéler le fil suivant même quand le premier tour était encore en train de se placer |
| 16 | [0a46c5b1](https://github.com/tofunori/atelier-studio/commit/0a46c5b19342e829ed2c0b877411c42f4a093c8c) | Réunir le repérage des notes et des couleurs et garder les surlignages intacts pendant le flux |
| 28 | [41f3935a](https://github.com/tofunori/atelier-studio/commit/41f3935a664ad0e7eee15cff407b4fd19b3d0ea5) | Relire la rangée de la question en tête sans parcourir tout le fil à chaque défilement |
| 33 | [13719007](https://github.com/tofunori/atelier-studio/commit/13719007400ec6ec51359198d47e48a80812b15d) | Réutiliser le texte et les positions des rangées intactes pendant les réponses annotées |
| 65 | [c66ad6b3](https://github.com/tofunori/atelier-studio/commit/c66ad6b3eab140ac963f500dd4571959c3051dba) | Suivre le chat du lecteur uniquement à la demande et isoler la frappe du reste du volet |
| 75 | [9236d24a](https://github.com/tofunori/atelier-studio/commit/9236d24ab06689c400a7a89c63667bdbddcc81f9) | Mutualiser les citations du chat sans recharger le catalogue à chaque fragment et reprendre à la reconnexion |
| 81 | [9481f036](https://github.com/tofunori/atelier-studio/commit/9481f0363b26613b64bdcedd69ddfe4304f46f5e) | Recalculer les repères dès la première différence du fil sans relire le texte inchangé |
| 88 | [7ba59324](https://github.com/tofunori/atelier-studio/commit/7ba593244a45b0a82c02932cccc869d5e20c3e8e) | Chat — suspendre l'animation du suivi tant que le lecteur garde la main |
| 89 | [c355f3dc](https://github.com/tofunori/atelier-studio/commit/c355f3dcc276494bbf95fd0b98792618fa450f7d) | Chat — suivre les corrections tardives de hauteur sans relire chaque mise en page |
| 91 | [3f5ad6c0](https://github.com/tofunori/atelier-studio/commit/3f5ad6c08199bde92a1d6c0cd19cd6d627831f32) | Chat — suspendre la liste à couvert et reprendre le flux à la position lue |
| 93 | [178b0d7e](https://github.com/tofunori/atelier-studio/commit/178b0d7e485c88363de171c7fade283364b23da1) | Chat — conserver la sélection lors du déplacement d'une rangée du fil |
| 95 | [d56d335a](https://github.com/tofunori/atelier-studio/commit/d56d335a5cd79840f287814f0d3a10d0a5eba60e) | Chat — conserver les rangées visibles sous la galerie pour accélérer la reprise |
| 96 | [ded2f013](https://github.com/tofunori/atelier-studio/commit/ded2f01377349986e619a3ddf38eda0188cd6c12) | Chat — garder le passage sélectionné lorsque le fondu quitte les premiers mots |
| 101 | [d3f69e25](https://github.com/tofunori/atelier-studio/commit/d3f69e25e970a302350fdfb3e408cc85ea5236ff) | Préserver le suivi de la réponse quand une correction de hauteur retarde le défilement |
| 107 | [e7e06c55](https://github.com/tofunori/atelier-studio/commit/e7e06c55adb77d3f47860d77b8ed3ab9ea628227) | Chat — reprendre le suivi au bas atteint par la molette avant le dernier rendu |
| 115 | [821598b9](https://github.com/tofunori/atelier-studio/commit/821598b948824efe35d6c0dd7f742f0d18465ede) | Chat — suspendre les chronos et les animations de commande à couvert |
| 116 | [1994b71f](https://github.com/tofunori/atelier-studio/commit/1994b71f5c6e892912446c48fc17c604f51029d0) | Chat — suspendre aussi les objectifs et la vue d’agent quand la galerie les recouvre |

## Sous-agents

Tester un changement de texte qui conserve la taille du rapport. Vérifier que seul le volet visible travaille et que la lecture reprend après interruption.

**Code** · [useSubagentEvents.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/hooks/useSubagentEvents.ts) · [agent_history.rs](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/rust/crates/atelier-runtime/src/ws_router/agent_history.rs) · [agentHistory.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/lib/agentHistory.ts)

**Tests** · [agentHistory.test.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/lib/agentHistory.test.ts) · [SubagentView.test.tsx](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/chat/SubagentView.test.tsx)

| Ordre | Révision | Objet |
| ---: | --- | --- |
| 97 | [0e8f3ea4](https://github.com/tofunori/atelier-studio/commit/0e8f3ea45dae5ed34b81ee8fc6daf015071e3226) | Chat — suivre le texte du sous-agent visible et suspendre le rendu du parent recouvert |
| 98 | [6fdf8c43](https://github.com/tofunori/atelier-studio/commit/6fdf8c431bced498273c8eb15efecf3b70322f92) | Chat — garder le premier clic sur les agents pendant le chargement du menu |
| 99 | [5a22cf49](https://github.com/tofunori/atelier-studio/commit/5a22cf49f867a07bd3f47ab6fa2ca258bae48ccb) | Historiques des sous-agents : confirmer les révisions sans redécoder les journaux inchangés |
| 100 | [5ecb8a55](https://github.com/tofunori/atelier-studio/commit/5ecb8a557f3030039e66b7d68cdc907600e32e8a) | Suspendre les lectures masquées du chat et protéger les rapports ouverts |
| 105 | [50f9a9cb](https://github.com/tofunori/atelier-studio/commit/50f9a9cbd2f44987d830de1acc92f9af30b4eca5) | Sous-agents — éviter les copies de réponse et la double lecture des rapports modifiés |
| 109 | [bc9eb5e9](https://github.com/tofunori/atelier-studio/commit/bc9eb5e956679a09e45ca74d7abf97eb3ee7492f) | Garder les révisions de deux copies du même rapport datées différemment |
| 112 | [1c00e29f](https://github.com/tofunori/atelier-studio/commit/1c00e29f3b42337009fbbdc4b632d2744a5dbc68) | Tester les historiques dérivés avec la cible ES2020 du projet |

## Fermeture des PDF

Fermer pendant une extraction, un zoom et une sélection. Revenir de la galerie avec les touches de navigation, puis contrôler les surfaces, les tâches en vol et l’historique de lecture.

**Code** · [pdf_viewer_6.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/src/browser/pages/pdf_viewer_6.ts) · [pdf_runtime.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/src/browser/pdf_runtime.ts) · [pdf_thumbs.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/src/browser/pdf_thumbs.ts)

**Tests** · [pdf_performance.spec.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/tests/e2e/pdf_performance.spec.ts) · [pdf_render_pipeline.test.mts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/tests/unit/pdf_render_pipeline.test.mts) · [pdf_selection.spec.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/tests/e2e/pdf_selection.spec.ts)

| Ordre | Révision | Objet |
| ---: | --- | --- |
| 1 | [127822ca](https://github.com/tofunori/atelier-studio/commit/127822cacbe95b3349ec55b6e32652d53cd67de6) | Fermer les rendus et libérer les images du lecteur PDF dès le retrait de son cadre |
| 3 | [0d8cc191](https://github.com/tofunori/atelier-studio/commit/0d8cc191195244045dbdc03939a800870cb82220) | Mesurer douze images réellement peintes pendant le défilement d'une thèse |
| 25 | [ba43a416](https://github.com/tofunori/atelier-studio/commit/ba43a4163ab97afbe1a8dbf7ebbd41a7b197db9e) | Libérer les images des pages et des découpes PDF hors champ et interrompre les extractions à la fermeture |
| 29 | [559eac6f](https://github.com/tofunori/atelier-studio/commit/559eac6f90404ca18025a926169a483fd4484647) | Arrêter les lectures PDF, les veilles et les canaux LaTeX au retrait définitif du lecteur |
| 30 | [1a9a3775](https://github.com/tofunori/atelier-studio/commit/1a9a377566e552365f37b79caa30998bf614b01e) | Arrêter les rappels et les lectures Zotero restantes sans interrompre les enregistrements PDF |
| 49 | [f910cde1](https://github.com/tofunori/atelier-studio/commit/f910cde126abc4ab66bb12de89321de37ba792ff) | Vérifier chaque étape du parcours clavier après chargement de la barre du lecteur |
| 55 | [1636cb38](https://github.com/tofunori/atelier-studio/commit/1636cb38e1f4a689a7600113e46e379b1547add7) | Réessayer la position refusée au départ et préserver le trajet clavier du volet PDF |
| 60 | [679b374f](https://github.com/tofunori/atelier-studio/commit/679b374f7e2e8d2ed67a2f5c0809d9679a242c74) | Revenir à la bonne colonne après deux sauts PDF et ignorer une lecture terminée après fermeture |
| 64 | [78974efc](https://github.com/tofunori/atelier-studio/commit/78974efc3c6333bad905166d7e6dd1dad89841bb) | Finir le retour horizontal du PDF quand WebKit recale une autre page en hauteur |
| 70 | [7f6040a9](https://github.com/tofunori/atelier-studio/commit/7f6040a9ccceb61f28f5b3557c7e248df20459d9) | Décharger le lecteur PDF autonome au retour à la grille, même en cours d’ouverture |
| 77 | [34b7ed9d](https://github.com/tofunori/atelier-studio/commit/34b7ed9dcd6cf7df52c946001ab95034c78402ba) | Oublier le chargement d’une iframe fermée avant de recibler le même document |
| 84 | [32899df3](https://github.com/tofunori/atelier-studio/commit/32899df3f5bb68940bffc053e45599ad64bd5700) | Donner au PDF de la galerie autonome un retour au clavier qui attend la note et libère le lecteur |
| 90 | [bbdbcd9e](https://github.com/tofunori/atelier-studio/commit/bbdbcd9ea3c98b828a5b36ba574b8eba730bf7a8) | Galerie — libérer les cadres masqués retirés et ignorer le défilement du chat voisin |
| 118 | [77bcf326](https://github.com/tofunori/atelier-studio/commit/77bcf3265c97a40ea9129e104fb5eeddf33d4c93) | Mesurer la vitesse de sélection du PDF entre images successives |

## Zotero et bibliothèque

Essayer huit lecteurs, dont un annoté. Contrôler la mise en veille volontaire des lecteurs masqués et la reprise du bon fichier, de la bonne page et de la sélection.

**Code** · [readerSleep.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/biblio/readerSleep.ts) · [BiblioReaders.tsx](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/biblio/BiblioReaders.tsx) · [lecture_pdf.rs](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/rust/crates/atelier-zotero/src/biblio/lecture_pdf.rs)

**Tests** · [readerSleep.test.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/biblio/readerSleep.test.ts) · [BiblioReaders.test.tsx](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/biblio/BiblioReaders.test.tsx) · [pdf_zotero.spec.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/tests/e2e/pdf_zotero.spec.ts)

| Ordre | Révision | Objet |
| ---: | --- | --- |
| 12 | [dd468cf8](https://github.com/tofunori/atelier-studio/commit/dd468cf86b1f5df07cf938046b1ea17c8bbc3c4d) | Rendre les lecteurs Zotero les plus anciens dès le cinquième PDF, avec accord du lecteur |
| 13 | [92dec830](https://github.com/tofunori/atelier-studio/commit/92dec83087599809c39b72d43fbe009e03ad1670) | Vérifier aussi sous WebKit la mise en veille, la reprise et le retrait des lecteurs PDF |
| 19 | [6be41457](https://github.com/tofunori/atelier-studio/commit/6be414572337139657349dbc4d58dfb67e6485f5) | Conserver le projet WebKit de lecture qui couvre déjà le cycle de vie PDF |
| 36 | [11067b17](https://github.com/tofunori/atelier-studio/commit/11067b179ae7be6cbf1d1664cefd257b331d41a5) | Relâcher la bibliothèque PDF et ses vignettes à la fermeture, préserver les éditions en vol |
| 37 | [55d79b77](https://github.com/tofunori/atelier-studio/commit/55d79b7778405b0b242f2db92c4bba921b4a6f5c) | Couvrir la bibliothèque PDF et le clavier CSV sous Chromium et WebKit |
| 38 | [f6a22096](https://github.com/tofunori/atelier-studio/commit/f6a22096f50ff7192c019ecf03cd48e29a7b72ee) | Garder les grandes bibliothèques PDF en JSON indexé et fusionner les notes par identifiant |
| 41 | [bd352bac](https://github.com/tofunori/atelier-studio/commit/bd352bacc12b0c29aec1c214f03cf610ad7beca3) | Redemander le repos du PDF à l’échéance normale si la demande anticipée reste sans réponse |
| 44 | [8dc56b22](https://github.com/tofunori/atelier-studio/commit/8dc56b22767636f3bb4c5e4f29426e3d916669a6) | Lire la pièce PDF depuis une copie Zotero validée sans charger le catalogue entier |
| 56 | [07d30a6d](https://github.com/tofunori/atelier-studio/commit/07d30a6d0e0c2e1bfe068529645ff7fd35f0302c) | Retrouver la page Zotero par sa clé indexée sans parcourir les réglages de toute la bibliothèque |
| 66 | [5a2e7ef7](https://github.com/tofunori/atelier-studio/commit/5a2e7ef7438536dcd763863e1fd7d289a9b0731d) | Attendre le chargement des favoris avant de vérifier la pastille de lecture |

## Conflits et annulation dans les PDF

Éditer et supprimer des notes en concurrence. Contrôler le dernier mot du brouillon, l’ordre des notes, la révision vérifiée sous verrou et le réessai après une réponse perdue.

**Code** · [pdf_store.rs](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/rust/crates/atelier-gallery/src/documents/pdf_store.rs) · [pdf_writes.rs](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/rust/crates/atelier-gallery/src/documents/pdf_writes.rs) · [pdf_undo.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/src/browser/pdf_undo.ts)

**Tests** · [http_smoke.rs](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/rust/crates/atelier-gallery/tests/http_smoke.rs) · [pdf_annot_retry.spec.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/tests/e2e/pdf_annot_retry.spec.ts) · [pdf_undo.spec.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/tests/e2e/pdf_undo.spec.ts)

| Ordre | Révision | Objet |
| ---: | --- | --- |
| 31 | [82a17ab9](https://github.com/tofunori/atelier-studio/commit/82a17ab9e267064a8933dfa9769dcbb0c32387c7) | Préserver les suppressions et la dernière note PDF quand une sauvegarde est encore en vol |
| 32 | [7f0f44ad](https://github.com/tofunori/atelier-studio/commit/7f0f44ad303d7c2173282d2c3e6e195320e5694e) | Fermer canaux, lecteurs de révision et renvois SyncTeX sans interrompre la sauvegarde LaTeX |
| 34 | [e8f5a0ec](https://github.com/tofunori/atelier-studio/commit/e8f5a0ec083bb3d7646b810a6413afcfd6073fe7) | Vérifier les types des tests PDF et mesurer les six secondes d’annulation dans le lecteur |
| 43 | [58db344c](https://github.com/tofunori/atelier-studio/commit/58db344cfd93480884970878a6d853f970b8d585) | Sauvegarder les annotations sans décoder ni réécrire les coordonnées des autres documents |
| 46 | [0dbf1aa1](https://github.com/tofunori/atelier-studio/commit/0dbf1aa121e388509023e1600fc228daaa3a41b4) | Ne poster que les annotations modifiées, sauver la page au départ et borner les recherches de pages visibles |
| 50 | [9eb5b9f2](https://github.com/tofunori/atelier-studio/commit/9eb5b9f203f85f56fdf7d73441d93a155f5339e1) | Recueillir le dernier mot des mémos et des zones de texte avant de libérer les pages du PDF |
| 54 | [59542192](https://github.com/tofunori/atelier-studio/commit/59542192f2526bf3f5dfb1abeef4188c330c7ca5) | Restaurer les annotations à leur place sans renvoyer les notes voisines |
| 57 | [9de61047](https://github.com/tofunori/atelier-studio/commit/9de61047f721c5efefac02f1f04fef002c7d0684) | Libérer notes, index et historique du lecteur retiré même en attente d’un accusé de réception |
| 58 | [e023e9f8](https://github.com/tofunori/atelier-studio/commit/e023e9f8d0cb3ab534420937e95841c04e0565de) | Annuler et rétablir un lot de notes en un parcours, dans l’ordre final du document |
| 117 | [872c2d75](https://github.com/tofunori/atelier-studio/commit/872c2d750a0a4666064fd99525441fc73262e458) | PDF — vérifier la version de la note ciblée sous le verrou du projet ou de Zotero |

## LaTeX et lecture scindée

Recompiler pendant une recherche ou une ronde. Faire échouer la dernière compilation, rouvrir après fermeture, vérifier le document affiché et les repères du dernier texte accepté.

**Code** · [pdf_sync.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/src/studio/features/latex/pdf_sync.ts) · [pdf_note_layer.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/src/studio/features/latex/pdf_note_layer.ts) · [annotations.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/src/studio/features/latex/annotations.ts)

**Tests** · [latex_annotations_sync.test.mts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/tests/unit/latex_annotations_sync.test.mts) · [latex_pdf_note_layer.test.mts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/tests/unit/latex_pdf_note_layer.test.mts) · [latex_pdf_sync.spec.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/tests/e2e/latex_pdf_sync.spec.ts)

| Ordre | Révision | Objet |
| ---: | --- | --- |
| 2 | [05dce8fe](https://github.com/tofunori/atelier-studio/commit/05dce8fe2085f8ef5e1e8a9f943fa58dd6824456) | LaTeX — détruire les tâches PDF.js remplacées et rendre la mémoire des volets fermés |
| 4 | [7f70c896](https://github.com/tofunori/atelier-studio/commit/7f70c8967fb0c8169a6fdb936bffe5cddcb7266f) | Redessiner le dernier PDF lisible après fermeture et relâcher les rendus bloqués |
| 42 | [93edb98d](https://github.com/tofunori/atelier-studio/commit/93edb98d214fbc7c125bb22b75c1be78e0660014) | Vérifier le double garde-fou du bouton Compiler après fermeture du lecteur |
| 45 | [aaaddb6c](https://github.com/tofunori/atelier-studio/commit/aaaddb6cb415321bcd41205deaf03217e1908cc1) | Attendre la fin des requêtes de diagnostic LaTeX avant de fermer le serveur de test |
| 71 | [17867249](https://github.com/tofunori/atelier-studio/commit/17867249827e819ae5a2f3559f2ef28fca9d0a7e) | Relâcher les pages de sélection LaTeX et arrêter le défilement dès la fin du geste |
| 92 | [2683876f](https://github.com/tofunori/atelier-studio/commit/2683876f9de4ca93d966f3d106032a6eaf07235d) | LaTeX — décharger le PDF à la fermeture de la visionneuse autonome sans perdre le source |
| 103 | [fcd081e8](https://github.com/tofunori/atelier-studio/commit/fcd081e8e4f9f6845702d41bd21f19fa0ec44490) | LaTeX — détacher les lecteurs du dernier PDF à la fermeture de l’aperçu |
| 106 | [d3bae89d](https://github.com/tofunori/atelier-studio/commit/d3bae89dc19d8d3f94f1eea087a816378fe2caee) | LaTeX — ne plus indexer les pages dont la lecture finit après fermeture |
| 111 | [a88150bf](https://github.com/tofunori/atelier-studio/commit/a88150bf3255f048cacbff7a1feace018ef9219f) | LaTeX — garder uniquement les notes du PDF actif et libérer la colonne à la fermeture |
| 113 | [8208f369](https://github.com/tofunori/atelier-studio/commit/8208f3699faf015677ec1c559dfc1919be361612) | LaTeX — indexer les lignes une fois par manuscrit et libérer le texte à la fermeture du PDF |
| 114 | [6cd28c45](https://github.com/tofunori/atelier-studio/commit/6cd28c455ce47612bfef7c511b93c8e841c154d0) | Vérifier la restitution des deux index de notes du PDF compilé dans les navigateurs |
| 119 | [48a475cd](https://github.com/tofunori/atelier-studio/commit/48a475cd2d531357ac60aa16a7eda15d7528cf9e) | LaTeX — retrouver les notes après une panne, préserver les saisies et libérer les repères à la fermeture |
| 120 | [3301c28e](https://github.com/tofunori/atelier-studio/commit/3301c28ea4acdb51a3218a52e2cf61cb87d7302d) | LaTeX — regrouper les annotations par page et décharger la vue scindée à sa fermeture |

## Documents Word

Ouvrir une session contenant des légendes, des renvois et des tableaux. Vérifier les annulations groupées, le rétablissement et la relecture des octets.

**Code** · [session.rs](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/rust/crates/atelier-docx/src/session.rs) · [docx_captions.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/src/browser/docx_captions.ts) · [docx_spacing.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/src/browser/docx_spacing.ts)

**Tests** · [seance_en_memoire.rs](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/rust/crates/atelier-docx/tests/seance_en_memoire.rs) · [docx_captions.test.mts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/tests/unit/docx_captions.test.mts) · [docx_spacing.test.mts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/tests/unit/docx_spacing.test.mts)

| Ordre | Révision | Objet |
| ---: | --- | --- |
| 22 | [91e77f96](https://github.com/tofunori/atelier-studio/commit/91e77f969183088f9767010f9e173b517e26ac79) | Rejouer les coupes et les légendes Word de façon stable dans les lots et les anciens journaux |
| 35 | [ed26ed37](https://github.com/tofunori/atelier-studio/commit/ed26ed37373a4a63cf39845a3774d7440195a6e7) | Observer la barre Word en une passe et garder le point de clic en dehors de la palette |
| 40 | [a9a5bd1f](https://github.com/tofunori/atelier-studio/commit/a9a5bd1fc0ffc19fb083ddb532168cd487f11060) | Vérifier la protection contre la réouverture Word à 599 puis à 600 ms |
| 72 | [ec5c9bbb](https://github.com/tofunori/atelier-studio/commit/ec5c9bbb05d911a35eed8806a2fe3bd7d11a4ca8) | Borner les recherches de renvois Word sans empiler un appel par fragment |
| 110 | [16d5a656](https://github.com/tofunori/atelier-studio/commit/16d5a65650e6093a75733ff15bc8813ba79a93ad) | Word — éviter un index par cellule pour les tableaux à espacements fixes |

## Édition et reprise

Retarder un accusé, taper une nouvelle phrase et tenter de quitter. Contrôler la version sur le disque et le retour de la revue dans les carnets et les éditeurs.

**Code** · [NotebookTab.tsx](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/NotebookTab.tsx) · [diff_versions.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/src/browser/diff_versions.ts) · [review_authors.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/src/studio/core/review_authors.ts)

**Tests** · [NotebookTab.test.tsx](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/src/components/NotebookTab.test.tsx) · [unsaved_buffers.spec.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/tests/e2e/unsaved_buffers.spec.ts) · [diff.spec.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/tests/e2e/diff.spec.ts)

| Ordre | Révision | Objet |
| ---: | --- | --- |
| 10 | [9879331a](https://github.com/tofunori/atelier-studio/commit/9879331a55ad1892cd13c3deea129dcf4af7cd9c) | Conserver la cellule jusqu’à confirmation du moteur et vérifier la sauvegarde sur disque avec Jupyter |
| 21 | [f0b934bf](https://github.com/tofunori/atelier-studio/commit/f0b934bff75a4e90163953ef50c7f61afe3b4edc) | Conserver le texte enregistré quand un brouillon Markdown arrive en retard |
| 23 | [74bc550c](https://github.com/tofunori/atelier-studio/commit/74bc550c97a4723e9816b9eaca3be7cf1c55868d) | Caler les annulations sur les réponses de chaque version du brouillon |
| 27 | [a7c3a61e](https://github.com/tofunori/atelier-studio/commit/a7c3a61ed3a286d2fb0ae72261008daa2a1d1ba8) | Reprendre la dernière frappe même si le rechargement la devance et stabiliser la lecture des figures LaTeX |
| 59 | [3c05b384](https://github.com/tofunori/atelier-studio/commit/3c05b3845f0765b75b5db0f97ad088b9a69df0e1) | Démarrer le calcul des mots avant le dessin des grandes revues LaTeX et ignorer les retours périmés |
| 61 | [8be62e0b](https://github.com/tofunori/atelier-studio/commit/8be62e0b9613eb88ac10232b6dd2fa57f766898f) | Éviter de relire toute la liste Markdown quand la dernière puce ou son libellé arrive par fragments |
| 62 | [dfc3512f](https://github.com/tofunori/atelier-studio/commit/dfc3512fbefedecda490d43c1663c122db8d6cd3) | Rejouer les révisions LaTeX sans garder chaque version et isoler les choix du code par éditeur |
| 74 | [51e68e7d](https://github.com/tofunori/atelier-studio/commit/51e68e7d79e470f1f7224739b04a682a666b3e9e) | Retarder le seul accusé du brouillon et vérifier aussi Markdown quand la lecture devance la dernière écriture |
| 83 | [df40c671](https://github.com/tofunori/atelier-studio/commit/df40c671205c8cb2c2e954e874999d83a3f43220) | Vérifier les deux bases de l’annulation en retenant le seul accusé du fichier dans la page |

## iPhone

Importer un livre, changer de page et reprendre après fermeture. Simuler le refus d’une pièce, puis une perte de réponse après transmission. Contrôler la file de reprise et la taille des copies sur un appareil.

**Code** · [ChatResumeStore.swift](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/mobile-native/Sources/AtelierUI/ChatResumeStore.swift) · [DocumentResumeStore.swift](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/mobile-native/Sources/AtelierUI/DocumentResumeStore.swift) · [LibraryModel.swift](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/mobile-native/Sources/AtelierUI/LibraryModel.swift)

**Tests** · [GalleryTests.swift](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/mobile-native/Tests/GalleryTests.swift) · [SharedPDFAnnotationsTests.swift](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/mobile-native/Tests/SharedPDFAnnotationsTests.swift) · [ChatTests.swift](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/mobile-native/Tests/ChatTests.swift)

| Ordre | Révision | Objet |
| ---: | --- | --- |
| 73 | [0d2faaac](https://github.com/tofunori/atelier-studio/commit/0d2faaac6268af593d081abbf983a67423ea4ed9) | Conserver la position iPhone sans retenir les pages PDF ni les images décodées des documents fermés |
| 80 | [72e68d85](https://github.com/tofunori/atelier-studio/commit/72e68d85d2091374c3c2cda23f13e549bc437564) | Libérer la lecture adaptée sur iPhone, restaurer ses repères et vider la file d’annotations après fermeture |
| 85 | [9d0c385c](https://github.com/tofunori/atelier-studio/commit/9d0c385c4f0f8767884afc67acf9c7a3d7a2db9d) | Créer et vérifier chaque révision PDF indépendamment dans les tests de reprise iPhone |
| 86 | [32fd0433](https://github.com/tofunori/atelier-studio/commit/32fd0433f5a08ebff3b45fa27f9d438ef7cd4227) | Libérer les PDF depuis les raccourcis de la galerie et relire les annotations hors ligne une seule fois |
| 87 | [a6cd12be](https://github.com/tofunori/atelier-studio/commit/a6cd12bed8d6b7942cfa7177d5475bfab2869db5) | iPhone — séparer la position des octets du lecteur et publier la reprise sans réécrire le livre |
| 102 | [a0d5bcce](https://github.com/tofunori/atelier-studio/commit/a0d5bcceef44756c44f0addf29784f825b3b1d3e) | iPhone — relâcher les imports refusés et isoler les grands PDF locaux |
| 108 | [cb7381f5](https://github.com/tofunori/atelier-studio/commit/cb7381f5478d29819fed93735285ee2de2856622) | iPhone — partager les PDF à la reprise et garder les envois refusés hors de l’historique |

## Campagnes de vérification

Vérifier les attentes sur un résultat observable, la stabilité des parcours, les diagnostics Swift et la séparation des mesures instrumentées et des essais de CPU.

**Code** · [chat_stream_bench.mts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/scripts/bench/chat_stream_bench.mts) · [history_replay_bench.mts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/scripts/bench/history_replay_bench.mts) · [ci.yml](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/.github/workflows/ci.yml)

**Tests** · [golden.spec.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/tests/visual/golden.spec.ts) · [pdf_zoom.spec.ts](https://github.com/tofunori/atelier-studio/blob/3301c28ea4acdb51a3218a52e2cf61cb87d7302d/gallery/tests/e2e/pdf_zoom.spec.ts)

| Ordre | Révision | Objet |
| ---: | --- | --- |
| 9 | [d33392fd](https://github.com/tofunori/atelier-studio/commit/d33392fd6238ec71502e18a3ff9f5cc3981a2177) | Mesurer le temps CPU de Chromium et contrôler les déplacements de mots pendant la réponse |
| 11 | [695b901d](https://github.com/tofunori/atelier-studio/commit/695b901d98f8e8cddde0a60729782d788044f999) | Donner les échecs visuels détaillés dans les annotations de la PR |
| 15 | [a10acf58](https://github.com/tofunori/atelier-studio/commit/a10acf588499c1777add3d9fd55ec9a656fd8c90) | Attendre le fil réellement visible et la section chargée avant de comparer les captures |
| 17 | [2b999d7d](https://github.com/tofunori/atelier-studio/commit/2b999d7d706aff4b8053ea98819a2c98702e7dff) | Sélectionner le fil de mesure même si l’accueil arrive après la barre latérale |
| 18 | [82efa9f0](https://github.com/tofunori/atelier-studio/commit/82efa9f0d29f81113ea6c7188b86ce4cd57490b7) | Attendre la figure annotée, les polices et les réglages avant la capture de contrôle |
| 39 | [f946ec16](https://github.com/tofunori/atelier-studio/commit/f946ec165c68fcd53e644b54f3a2a96d4849d92a) | Synchroniser la molette native avec le rendu et vérifier chacun des vingt crans de zoom |
| 63 | [c626a308](https://github.com/tofunori/atelier-studio/commit/c626a308faa70738e056ccd6253b3766302cc237) | Attendre les vrais imports de la carte et de l’aperçu avant les assertions à froid |
| 76 | [514f3637](https://github.com/tofunori/atelier-studio/commit/514f36370190f20a4a22819b524c7e8b5a29b4e7) | Retenir la requête de la galerie avec la version de Promise du projet navigateur |
| 79 | [b3ab7aad](https://github.com/tofunori/atelier-studio/commit/b3ab7aad0ef95d7493536aadedef37d3c24e1a70) | Faire remonter les erreurs Swift et les tests XCTest en échec dans les annotations de la PR |

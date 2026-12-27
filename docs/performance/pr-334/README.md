# Reprendre les travaux de la PR 334

**Point de départ pour les agents et les personnes qui maintiennent Atelier.**
Les mesures des 26 et 27 décembre 2026 permettent de retrouver un problème, le test qui
le reproduit et le compromis retenu. Pour une modification isolée, commencer par le
scénario concerné. Les commandes de lecture fonctionnent en quelques instants, hors
ligne, avec Python 3.10 ou plus récent. Elles ne lancent ni Atelier ni les bancs.

Depuis la racine du dépôt, choisir la commande utile.

```sh
python3 docs/performance/pr-334/mesures.py
python3 docs/performance/pr-334/mesures.py --liste
python3 docs/performance/pr-334/mesures.py clavier p95Key
python3 docs/performance/pr-334/mesures.py groupe pss
python3 docs/performance/pr-334/mesures.py scindee-editions
```

Pour explorer les 91 scénarios dans un navigateur, générer une page autonome dans
un dossier temporaire. Ouvrir le fichier indiqué par la dernière commande.

```sh
sortie="$(mktemp -d)" || exit 1
python3 docs/performance/pr-334/mesures.py --html > "$sortie/atelier-334.html"
printf '%s\n' "$sortie/atelier-334.html"
```

## Quelle vérification choisir ?

| Symptôme | Ce qu’il faut préserver | Point d’entrée et test |
| --- | --- | --- |
| Fermeture ou mise à jour pendant la saisie | Un reçu doit correspondre au document, à la session et à la dernière révision. Un refus ou une nouvelle frappe laisse le texte récupérable. | [Garde de fermeture](../../../src/components/UnsavedDocumentsGuard.test.tsx) · [Brouillons](../../../gallery/tests/unit/draft_keeper.test.mts) · [Parcours](../../../gallery/tests/e2e/unsaved_buffers.spec.ts) |
| Écrasement, mauvaise conversion ou nettoyage abusif | Deux écritures concurrentes sur la même version produisent un succès et un conflit. Relire le fichier gagnant. Conserver les octets non décodables et les temporaires étrangers. | [Première campagne](audit.md) · [Tests HTTP](../../../rust/crates/atelier-gallery/tests/http_smoke.rs) |
| Suppression pendant un filtre ou une coupure | Seule la sélection visible et confirmée est concernée. Un retrait incertain suspend la file, y compris après relance. Ne jamais renvoyer automatiquement la suppression. | [Barre latérale](../../../src/components/Sidebar.test.tsx) · [Deux coupures](../../../src/App.horsLigne.test.tsx) · [Transaction](../../../rust/crates/atelier-runtime/src/ws_router/threads.rs) |
| Historique incomplet entre Mac et iPhone | Repartir de l’instantané si génération ou curseur divergent. Conserver les numéros déjà acquis après rattrapage. | [Réception](../../../src/lib/historyReceiver.test.ts) · [Route Rust](../../../rust/crates/atelier-runtime/src/ws_router/history.rs) · [iOS](../../../mobile-native/Tests/ChatTests.swift) |
| Chat coûteux ou saccadé | Vérifier le texte final, la sélection, la position de lecture et le retour au premier plan. Distinguer CPU du navigateur et délai de frappe. | [Flux](chat-pdf.md#chat) · [Visibilité](../../../src/components/chat/useStreamVisibility.test.tsx) · [Défilement](../../../tests/visual/chat-defilement.spec.ts) |
| Rapport de sous-agent relu sans changement | Un rapport visible reste lisible. Une réécriture de même longueur doit être détectée. À couvert, suspendre le sondage. | [Révision serveur](../../../rust/crates/atelier-runtime/src/ws_router/agent_history.rs) · [Cache](../../../src/lib/agentHistory.test.ts) · `vigie-4096-0` |
| PDF Zotero en mémoire | Séparer onglet masqué, mise en veille consentie et retrait définitif. Ne jamais évincer une édition en cours. Contrôler la page et les notes au retour. | [Politique](../../../src/components/biblio/readerSleep.ts) · [Test de veille](../../../src/components/biblio/readerSleep.test.ts) · [Retrait et cache de navigation](../../../gallery/tests/e2e/pdf_performance.spec.ts) |
| Bibliothèque Zotero qui grossit | Les fiches détaillées ont un plafond de 64 entrées et 8 Mio estimés. Contrôler l’invalidation à la déconnexion et distinguer le catalogue des fiches. | [Cache](../../../src/components/biblio/store.test.ts) · [Catalogue Rust](../../../rust/crates/atelier-zotero/tests/bibliotheque.rs) · `sqlite`, `position` |
| Word lent ou reprise incomplète | Garder les journaux interrompus. Le budget de 8 sessions et 64 Mio estimés s’applique aux sessions propres et inactives. Une session modifiée ou occupée reste protégée. | [Sessions](../../../rust/crates/atelier-gallery/src/docx/sessions.rs) · [Journal](../../../rust/crates/atelier-docx/src/session/journal.rs) · [Citations](../../../gallery/tests/e2e/docx_citations.spec.ts) |
| LaTeX lent, notes perdues ou aperçu périmé | Protéger la dernière paire PDF/SyncTeX, ignorer les réponses tardives, regrouper les lectures par page, annuler la file et libérer les repères à la fermeture. | [Vue scindée](chat-pdf.md#scindee) · [Couche de notes](../../../gallery/tests/unit/latex_pdf_note_layer.test.mts) · [Compilation en erreur](../../../gallery/tests/e2e/latex_compile_errors.spec.ts) |
| Signature et accès mobiles | Garder la clé dans le seul travail de signature. Les tests utilisent une clé jetable. Vérifier les cibles du manifeste et les sources Swift. | [Workflow](../../../.github/workflows/release.yml) · [Contrat](../../../scripts/release-security.test.mjs) · [Analyse mobile](../../../scripts/check-mobile-secrets.mts) |

## Ce que l’expérience a tranché

| Question | Résultat observé et limite |
| --- | --- |
| Le chat est-il plus léger ? | Dans Chromium, de 8,97 à 6,92 s CPU pour suivre la réponse et de 7,965 à 4,165 s en relisant le fil. Le coût baisse dans 79 des 80 paires, y compris en comptant la fin. Le texte reste complet. Les processus tournent en parallèle. |
| Le calcul masqué est-il gratuit ? | La [commande masquée](chat-pdf.md#outil-cache) passe de 1,65 à 0,07 s CPU sur cinq secondes. Dans un essai distinct, le [retour au texte](chat-pdf.md#navigation) passe de 0,6 à 77,8 ms. Toujours mesurer le retour. |
| Que rend le lecteur ? | La [PSS du rendu](chat-pdf.md#groupe) passe de 849,5 à 690,0 Mio pour huit PDF. Au retrait, les surfaces encore attachées sont vides dans 300 cas sur 300, mises en veille comprises. À 16 s, 183,9 et 184,9 Mio. Le gain durable après fermeture reste indémontré. |
| Une fuite native est-elle exclue ? | Après 120 retraits par version, aucune référence faible aux cadres ne survit aux collectes. Le maximum de PSS relevé entre les lots augmente de 318,8 à 331,7 Mio. Les pages partagées, le GPU et la mémoire du processus natif demandent des mesures séparées. |
| Quels résultats sont propres à une seule opération ? | [Word](audit.md) passe de 144 à 8 sessions réutilisables et de 43,4 à 11,7 ms par annulation en médiane. Pour trois corrections dans la [vue scindée LaTeX](chat-pdf.md#scindee), 288 demandes deviennent 3 et le fil de rendu passe de 611 à 79 ms. Les témoins diffèrent entre ces expériences. |

Le [parcours mixte](chat-pdf.md#mixte) illustre un résultat incertain. Le CPU augmente
sur la première série et baisse après reprise de la paire dont un envoi était en retard.
Conserver les deux résultats. Une piste exploratoire sur le fondu des mots à densité
double reste sans validation visuelle et sans gain reproductible à apparence constante.
Le fondu est conservé. Avant de le modifier, contrôler les emoji, la sélection, les
animations réduites et le délai jusqu’au texte complet.

## Rejouer uniquement le contrôle pertinent

Les [commandes de préparation et de validation du projet](../../PROTOCOLE_RELANCE.md)
restent la référence. Les exemples suivants s’utilisent dans un checkout équipé,
avec les sources navigateur et, pour le test Chromium, le `dist/` à jour du code à tester.
Chaque ligne est indépendante. Les tests fonctionnels rapides ne reproduisent pas
les conditions de toute la campagne.

```sh
# Chat et historiques
node_modules/.bin/vitest run src/components/chat/useSmoothedStream.test.tsx src/components/chat/useStreamVisibility.test.tsx src/lib/streamCoalesce.test.ts
node --expose-gc scripts/bench/history_replay_bench.mts --check
node scripts/bench/chat_stream_bench.mts --check --seconds 6 --hz 4 --chunk 180

# Zotero, recherche, Word et notes LaTeX
node_modules/.bin/vitest run src/components/biblio/readerSleep.test.ts src/components/biblio/BiblioReaders.test.tsx src/components/biblio/store.test.ts
node --expose-gc scripts/bench/pdf_search_bench.mts --check
node --test gallery/tests/unit/latex_pdf_note_layer.test.mts gallery/tests/unit/pdf_tex_notes.test.mts
node --test gallery/tests/unit/docx_captions.test.mts gallery/tests/unit/docx_spacing.test.mts

# Sauvegarde, conflits, historique hors ligne
node_modules/.bin/vitest run src/components/UnsavedDocumentsGuard.test.tsx src/App.horsLigne.test.tsx src/components/Sidebar.test.tsx
cargo test --manifest-path rust/Cargo.toml --locked -p atelier-gallery --test http_smoke durabilite_deux_serveurs_une_seule_ecriture_par_revision
cargo test --manifest-path rust/Cargo.toml --locked -p atelier-gallery --test http_smoke pdf_concurrent_tex_editors_cannot_overwrite_or_remove_a_newer_note
```

Le [banc du chat](../../../scripts/bench/chat_stream_bench.mts) vérifie le texte, le
retour du fil masqué, les mouvements de nœuds, la fenêtre de 40 mots et le tas
après collecte. Le [banc PDF](../../../scripts/bench/pdf_search_bench.mts) exerce
un index de 600 pages simulées avec des plafonds de 24 Mio en activité et de 8 Mio
après mise en veille. Le retrait d’un lecteur réel est couvert séparément dans
[Playwright](../../../gallery/tests/e2e/pdf_performance.spec.ts). Les
[contrôles de CI](../../../.github/workflows/ci.yml) restent la source des seuils en vigueur.

## À quel moment remesurer ?

1. Retrouver la révision du scénario et comparer le code concerné, par exemple
   `git diff 3301c28e -- src/components/chat gallery/src/browser/pdf_runtime.ts`.
   Si ce commit manque dans un clone court ou après une fusion condensée, utiliser
   les liens figés du [guide de revue](revue.md). La lecture des résultats ne dépend pas de Git.
2. Vérifier la même entrée, le même moteur, le zoom, la densité et le nombre de cœurs.
   Si le comportement a changé, comparer le témoin et le candidat sur la **même machine**.
   Alterner les deux ordres, sans autre campagne en parallèle. Distinguer paires
   indépendantes et fermetures successives dans un même navigateur.
3. Pour le chat, garder le même historique synthétique de 2 000 événements. Mesurer
   le flux puis la fin, vérifier l’identité des processus et le contenu complet.
   Comparer aussi le défilement et le délai de frappe. Pour les PDF, vérifier d’abord
   le dessin et le texte, puis mesurer à 1,2, 6 et 16 s, jusqu’à 125 s pour un lecteur.
   Réserver la collecte forcée au dernier point. La [méthode](chat-pdf.md#methode)
   précise le protocole. Une trace réseau peut elle-même retenir des données.
4. Ajouter un relevé daté avec révisions, commandes, environnement, entrées, nombre
   de passages, exclusions et résultats défavorables. Conserver cette référence
   historique. Un chiffre obtenu sous Linux ne donne pas le coût de WKWebView sur Mac.

## Sources et vérifications restantes

- [Première campagne](audit.md) et [28 actions au 26 décembre](suivi.csv).
  Le suivi fige l’état à `e797dc68`. Le [complément](chat-pdf.md) va jusqu’à
  `3301c28e`. Le [guide des 120 commits du complément](revue.md) classe le code
  et les tests en onze domaines.
- [Résultats des tests à cette révision](chat-pdf.md#tests) et
  [CI correspondante](https://github.com/tofunori/atelier-studio/actions/runs/52074981409).
  Les suites locales et distantes se recouvrent. Les exclusions sont détaillées.
  [React Doctor](../../../.github/workflows/react-doctor.yml) est informatif.
- [21 parcours sur appareils](recette-native.csv). Commencer par T01 à T07 pour
  la protection des données. T08 à T10 et T19 concernent Word et LaTeX, T11 et
  T20–T21 la reprise entre appareils, T12 la signature et T13 à T18 les performances. Utiliser des copies de test et consigner la révision
  réellement essayée. La recette du bundle signé sur Mac et de l’iPhone physique
  reste ouverte. La validation sur le simulateur iOS ne la remplace pas.
- Les points partiels de l’audit incluent les limites de transport, les données
  envoyées aux fournisseurs, VoiceOver et la génération des contrats. À `3301c28e`,
  `App.tsx` compte encore 4 945 lignes. Le contrôle des 630 modules porte sur
  les imports statiques de valeurs.

## Format des données

[mesures.json](donnees/mesures.json) associe à chaque `id` les révisions `ids`,
les indicateurs `items` (clé, libellé, unité) et les lignes `names`. L’accès
`info[ligne][indicateur][version]` donne la valeur. Si `paired` vaut faux, chaque
ligne est une étape. Les autres lignes sont des comparaisons appariées. Les scénarios
`commande-*` conservent la révision intermédiaire. Quatre scénarios de tableaux
mentionnent explicitement un prototype. Les champs `keysMs` contiennent les délais
individuels par paire puis par version. Les scénarios mixtes conservent la quatrième
paire d’origine dans `originalRound4`.

[zotero.csv](donnees/zotero.csv) et [retraits.csv](donnees/retraits.csv) décrivent
les 24 démarrages. A désigne `e797dc68` et B `3301c28e`. `live` vide indique
une mesure absente. `forced` signale une collecte demandée. `released` compte
les retraits avec surfaces attachées vides à `pagehide`. La PSS et le tas sont
en Mio. Le tas est déjà compris dans la PSS.

Les deux commandes suivantes contrôlent le dossier lui-même. La seconde utilise
Playwright avec Chromium et accepte la variable `CHROMIUM_BIN`.

```sh
python3 docs/performance/pr-334/test_mesures.py
node --test docs/performance/pr-334/tableau.test.mjs
```

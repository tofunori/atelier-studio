# Atelier pour iPhone (`mobile-native/`)

App SwiftUI native, iOS 26 ou plus récent, iPhone et iPad. C'est le client
mobile d'Atelier : le client web React/Tauri `mobile/` est gelé depuis le
2026-09-28 et n'est plus livré. L'app parle au Mac par la passerelle
`atelier-remote`, dans le tailnet Tailscale.

L'historique des étapes et des validations est dans [REDESIGN.md](REDESIGN.md),
[CHAT_POLISH.md](CHAT_POLISH.md) et [audits/](audits/).

## Ce que fait l'app

La refonte du 2026-12-28 (direction « A · Accueil ») tient en trois endroits,
et tout le reste s'ouvre par-dessus : Accueil, Galerie, Bibliothèque.

- **Accueil** : ce qui attend une réponse (demande d'accord, question,
  modifications à relire), ce qui travaille, puis les chats récents. Une
  demande se traite sur place, sans ouvrir le chat.
- **Chat** : le même fil que sur le Mac, en direct. Écrire, joindre jusqu'à six
  fichiers, citer un passage, arrêter, modifier un message, répondre aux
  demandes et aux questions. Un message écrit pendant une réponse, ou pendant
  que le Mac dort, part tout seul ensuite.
- **Galerie** : tous les fichiers d'un projet, chacun avec son aperçu, comme dans
  la galerie du Mac. On les filtre par format, statut, favori et dossier, on les
  trie, on garde ses filtres sous un nom. Un gros projet montre ses premiers
  fichiers tout de suite, et les autres suivent. Une figure se compare d'une version à
  l'autre et s'annote par zones.
- **Documents** : Word, LaTeX, Markdown, cahiers, tableaux et code. Les
  modifications d'un assistant se relisent une à une, un passage se reformule.
  Le Mac écrit dans le Word ; l'iPhone lui dit quoi changer. Quand un texte a
  changé des deux côtés, les versions se réunissent.
- **Bibliothèque** : celle de Zotero sur le Mac, par vues (en lecture, annotés,
  favoris), par collections et par groupes, avec ses étiquettes et ses plans de
  lecture. Une étoile, « lu » ou un classement fait ici se retrouve sur le Mac.
- **PDF** : surligneur en main, notes, recherche. Les annotations sont gardées
  ici puis envoyées au Mac.
- **Mode lecture** : le texte d'un article remis à la taille qu'on aime, sur une
  colonne. Les figures, les tableaux et les équations restent des images du PDF,
  à leur place ; un paragraphe coupé par une colonne ou une page se lit d'un
  trait. On y surligne et on y note comme sur la page, et on passe de l'un à
  l'autre au même endroit.
- **Calculs** : ceux du Mac, du NAS et de Narval. Chacun a sa page : où il en
  est, ce que dit son journal, pourquoi il s'est arrêté.
- **iPad** : la colonne des projets, le chat et le travail côte à côte, comme la
  fenêtre du Mac ; en portrait la colonne se replie.

## Architecture

| Élément | Rôle |
|---|---|
| `App/` | Point d'entrée, `Info.plist`, icônes |
| `Sources/AtelierUI/` | Package Swift : écrans SwiftUI, PDFKit, modèles réseau |
| `Renderer/chat-renderer.ts` | Rendu riche des messages (Markdown, tableaux, KaTeX, code) affiché dans un `WKWebView` |
| `Renderer/document-reader.ts`, `Renderer/reader/` | Page de lecture des documents : Word, LaTeX, Markdown, cahiers, tableaux |
| `Sources/AtelierUI/Resources/ChatRenderer/` | Bundles générés des deux rendus, committés |
| `Tests/` | Tests XCTest |
| `project.yml` | Projet XcodeGen (le `.xcodeproj` n'est pas suivi par Git) |
| `Config/Signing.xcconfig` | Signature ; inclut `Config/Local.xcconfig` s'il existe |

Passerelle : `rust/crates/atelier-remote` (binaire `atelier-remote-gateway`).
Atelier.app la lance quand Tailscale est actif ; elle écoute sur l'IP Tailscale
du Mac (port 18765) et sur `127.0.0.1:18765`. Tailscale Serve publie cette
écoute en HTTPS dans le tailnet, sur le port 8443 (jamais Funnel) :

```sh
tailscale serve --bg --https=8443 http://127.0.0.1:18765
```

Routes de `/remote/v1` ajoutées avec la refonte : `threads` dit ce qui attend
dans chaque chat (`attention`), `reviews` les documents à relire,
`word/{id}` lit et modifie un Word, `latex/{id}` donne ce qu'il faut pour lire un
`.tex`, `document/{id}` enregistre un texte,
`rephrase` reformule un passage, `figure/{id}` donne les versions et les notes
d'une figure, `search` et `zotero/search` cherchent dans les fichiers et les
articles, `compute/log` lit la fin du journal d'un calcul, Narval compris. Un
calcul arrêté porte sa cause (`memory`, `time`, `cancelled`, `machine`). Un Mac
plus ancien répond 404 : l'écran cache alors ce qu'il ne peut pas montrer.

Association : sur le Mac, Réglages → Général → Avancé → Appareils distants
(iPhone) → Ajouter. Sur l'iPhone, viser le code que le Mac montre, ou copier le
lien `atelier-native://pair?address=https://<mac>.<tailnet>.ts.net:8443&code=…`
et le coller dans l'app. Le jeton de l'appareil reste dans le
trousseau iOS. Détails et révocation : [docs/mobile/TAILSCALE_SERVE.md](../docs/mobile/TAILSCALE_SERVE.md).

## Compiler et tester

Swift ne compile pas sur Linux : tester sur un Mac avec Xcode 26 et XcodeGen
(`brew install xcodegen`), depuis la racine du dépôt.

```sh
xcodegen generate --spec mobile-native/project.yml
xcodebuild -project mobile-native/AtelierNative.xcodeproj -scheme AtelierNative \
  -destination 'platform=iOS Simulator,name=iPhone 17' \
  test CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=-
```

Rendu du chat et des documents, après une modification de `Renderer/` :

```sh
node mobile-native/scripts/build-chat-renderer.mts   # régénère le bundle à committer
node mobile-native/scripts/test-chat-renderer.mts    # jsdom
node mobile-native/scripts/test-chat-wrap.mts        # WebKit, 320 à 430 px
```

La CI (`.github/workflows/ci.yml`, job `mobile-native`, runner `macos-26`)
vérifie à chaque pull request que le bundle du rendu est à jour, lance ces deux
tests, génère le projet et exécute les tests XCTest sur un simulateur iPhone.
Elle photographie ensuite les écrans, sur iPhone et sur iPad, avec des données
d'exemple (artefact `mobile-native-captures`).

### Voir un écran sans Mac

`--example <écran>` ouvre l'app sur des données inventées, dans le simulateur
seulement (`Sources/AtelierUI/ExampleWorkspace.swift` ; la liste des écrans est
en tête de `scripts/captures.sh`) :

```sh
xcrun simctl launch booted <identifiant> --example word-review
bash mobile-native/scripts/captures.sh <udid> <AtelierNative.app> <dossier> [écran…]
```

La CI écrit aussi de petits aperçus dans son journal, pour les relire de
n'importe où : `scripts/previews.sh --read <journal> <dossier>`.

Dans le simulateur, `python3 mobile-native/scripts/connect-simulator.py <UDID>`
associe l'app au Mac sans passer par le presse-papiers.

## Installer sur l'iPhone

L'installation met à jour l'app en place : **ne jamais supprimer l'app de
l'iPhone avant de réinstaller**. Ses annotations, brouillons et son association
au Mac vivent dans l'app et disparaîtraient avec elle.

1. Une fois : `cp mobile-native/Config/Local.xcconfig.example mobile-native/Config/Local.xcconfig`,
   puis y mettre l'identifiant de l'app **déjà installée** sur l'iPhone et
   l'équipe Apple (Personal Team avec un compte gratuit). Ce fichier est ignoré
   par Git. Xcode doit être connecté au compte Apple (Settings → Accounts).
2. Brancher l'iPhone en USB, ou l'avoir jumelé pour le débogage réseau :
   Xcode → Window → Devices and Simulators → cocher « Connect via network ».
   L'installation par Wi-Fi ne marche qu'après ce jumelage, avec l'iPhone et le
   Mac sur le même réseau.
3. Lancer :

   ```sh
   mobile-native/scripts/install-iphone.sh
   ```

Le script génère le projet, compile pour iOS avec `-allowProvisioningUpdates`,
puis installe sur le premier iPhone joignable avec `xcrun devicectl`, sans
désinstaller. Il refuse d'installer si l'iPhone n'a pas déjà une app de cet
identifiant (sinon iOS en créerait une seconde, vide) ; pour une toute première
installation : `ATELIER_IPHONE_FIRST_INSTALL=1`. Autres réglages en tête du
script (`ATELIER_IPHONE_DEVICE` pour viser un appareil précis).

### Compte développeur payant

Avec l'Apple Developer Program, le profil vaut un an au lieu de 7 jours ; le
renouvellement hebdomadaire ci-dessous devient inutile. Une contrainte : iOS ne
met une app à jour que si la nouvelle build porte le même `application-identifier`
(identifiant d'équipe + identifiant d'app) que celle installée. Si l'équipe
payante a un autre identifiant que la Personal Team qui a signé l'app actuelle,
l'installation est refusée (« application-identifier entitlement does not
match ») et l'app en place reste intacte : **ne pas la supprimer pour
contourner**. Comparer d'abord l'identifiant de l'équipe payante (Xcode →
Settings → Accounts) avec celui de l'app installée, et ne changer
`DEVELOPMENT_TEAM` dans `Local.xcconfig` que s'ils sont identiques, ou après
avoir mis à l'abri les données de l'app (annotations envoyées au Mac,
association refaisable).

### TestFlight (sans câble ni Mac allumé)

Avec le compte payant, `mobile-native/scripts/upload-testflight.sh` archive
l'app et l'envoie sur App Store Connect ; elle s'installe ensuite depuis l'app
TestFlight de l'iPhone, et chaque build y reste 90 jours. Une fois au préalable,
dans le navigateur : enregistrer l'identifiant de l'app installée comme App ID
explicite (developer.apple.com → Identifiers), puis créer la fiche de l'app
dans App Store Connect avec cet identifiant. Le numéro de build (date UTC)
croît tout seul ; `ITSAppUsesNonExemptEncryption` vaut `false` (HTTPS et
trousseau seulement), donc TestFlight ne pose pas la question d'export.
`App/PrivacyInfo.xcprivacy` dit ce que l'app lit de l'appareil et pourquoi : le
compléter si elle se sert d'une autre
[API à déclarer](https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api),
sinon l'envoi est refusé. Même
identifiant et même équipe : le build TestFlight remplace l'app en gardant ses
données.

### Renouvellement automatique

Avec un compte Apple gratuit, l'app cesse de s'ouvrir 7 jours après la création
de son profil ; ses données restent intactes et une réinstallation la
réactive. Un LaunchAgent relance le script chaque lundi à 9 h :

```sh
sed -e "s#__HOME__#$HOME#g" -e "s#__REPO__#$HOME/Documents/atelier-studio#g" \
  mobile-native/scripts/renew-iphone.launchd.plist.example \
  > ~/Library/LaunchAgents/com.atelier.iphone-renew.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.atelier.iphone-renew.plist
launchctl kickstart gui/$(id -u)/com.atelier.iphone-renew   # essai immédiat
```

Journal : `~/Library/Logs/atelier-iphone-renew.log`. En cas d'échec, une
notification macOS le signale. Le script indique la date d'expiration du
nouveau profil ; s'il écrit « Xcode ne l'a pas renouvelé », lancer le
renouvellement chaque jour (retirer la clé `Weekday` du plist). Pour retirer
le LaunchAgent : `launchctl bootout gui/$(id -u)/com.atelier.iphone-renew`.

## Limites connues

- Signature gratuite : 7 jours, renouvelés par le script ci-dessus. Le Mac doit
  être allumé, connecté au compte Apple, et l'iPhone joignable au moment du
  renouvellement.
- Pas de notifications push Apple (elles exigent un compte payant). Les
  alertes passent par l'app ntfy, configurée dans Réglages → Notifications de
  l'app.
- Le Mac doit être éveillé, Atelier ouvert et Tailscale connecté des deux côtés :
  l'iPhone n'a pas de serveur à lui.
- La compilation LaTeX, l'écriture dans le Word et les calculs restent sur le Mac ;
  l'iPhone les demande ou les suit.

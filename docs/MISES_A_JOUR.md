# Mises à jour intégrées

Depuis la 2.4.1, Atelier se met à jour tout seul (Mac, AppImage et `.deb`).

## Comment ça marche

1. Une version publiée vérifie les mises à jour 15 secondes après le
   lancement, puis toutes les 6 heures. Elle consulte
   `https://github.com/tofunori/atelier-studio/releases/latest/download/latest.json`.
   Sur un build local, passer par Réglages › Général › Mises à jour ›
   Rechercher ou définir `ATELIER_UPDATE_CHECK=1`.
2. Une carte en bas à droite signale la nouvelle version. Si la fenêtre
   est en arrière-plan, une notification système la signale aussi.
   « Plus tard » masque cette version pendant 24 heures.
3. « Mettre à jour » vérifie les documents modifiés comme pour Quitter.
   Le téléchargement laisse les éditeurs disponibles. Après vérification
   de la signature, Atelier contrôle à nouveau les documents. Sans
   confirmation de leur sauvegarde ou de leur brouillon, l’installation
   est annulée.
4. Le module Tauri remplace `Atelier.app` sur Mac ou l’AppImage sous Linux.
   Pour un paquet `.deb`, `pkexec dpkg -i` demande le mot de passe.
   Atelier redémarre ensuite.

## Publication

Le workflow `.github/workflows/release.yml` exige un tag `vX.Y.Z` qui
correspond aux versions de l’app et à `docs/releases/<tag>.md`.
Les constructions Mac et Linux se font en parallèle, sans clé de mise
à jour. Mac est obligatoire. Chaque variante Linux réussie fournit
un `.deb` et une AppImage.

Sur un exécuteur distinct, le job `sign` contrôle les empreintes des
fichiers reçus. Seule la commande `tauri signer sign` reçoit la clé privée
et son éventuel mot de passe. Le DMG reste destiné à l’installation
manuelle. Sa signature macOS est indépendante de celle des mises à jour.

Le job `publish` vérifie chaque signature avec Minisign et la clé publique
configurée dans l’app. Il joint les paquets, les fichiers `.sig`, le DMG
et `latest.json` au brouillon GitHub. Il télécharge et compare toutes les
pièces avant de rendre la version publique. Si cette étape échoue, vérifier
le brouillon avant de relancer le workflow. Une version publique ne doit
pas être écrasée.

## La clé

- Privée : `~/.tauri/atelier-updater.key` sur le Mac de Thierry, et le
  secret GitHub `TAURI_SIGNING_PRIVATE_KEY` (sans mot de passe). Sans ce
  secret, `release.yml` s'arrête avant le build.
- Publique : `plugins.updater.pubkey` dans `src-tauri/tauri.conf.json`.
- **Perdre la clé privée** = plus aucune mise à jour possible pour les
  versions installées : il faudrait une nouvelle clé et une réinstallation
  à la main partout. La garder sauvegardée hors du Mac.

Remettre le secret (même clé) :

```
gh secret set TAURI_SIGNING_PRIVATE_KEY -R tofunori/atelier-studio < ~/.tauri/atelier-updater.key
```

## Essai sans publier

Sous Linux, avec les dépendances npm du dépôt et Minisign installés,
`ATELIER_TEST_MINISIGN=1 node --test scripts/release-security.test.mjs`
utilise une clé jetable et des paquets fictifs. Ce contrôle vérifie la
signature et le rejet d’un fichier altéré. Il ne lance aucune installation.

Pour tester le client avec un paquet de recette, définir
`ATELIER_UPDATE_ENDPOINT=<url de latest.json>`. Une version de publication
exige une adresse HTTPS. La clé publique compilée reste obligatoire.

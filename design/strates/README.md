# Icône « Strates »

Une page faite de couches de glace, avec une couche cuivre. Choisie le 2026-12-25.

| Dessin | Sert à |
|---|---|
| `icone.svg` | 48 px et plus : `src-tauri/icons/*.png`, `icon.icns`, `icon.ico`, `website/public/atelier-icon.png` |
| `icone-32.svg`, `icone-24.svg`, `icone-16.svg` | la même icône en trois couches, posée sur les pixels de sa taille |
| `iphone.svg`, `iphone-teinte.svg` | `AppIcon.appiconset` de l'app iPhone, bords pleins |
| `../Atelier.icon` | le Mac : les cinq couches, à ouvrir dans Icon Composer |

`src-tauri/icons/Assets.car` est la version compilée de `../Atelier.icon`, posée
telle quelle dans l'app par Tauri : le build ne dépend donc pas de la version de
Xcode. macOS s'en sert à toutes les tailles et en tire lui-même les styles sombre,
teinté et transparent ; `icon.icns` reste en secours. Après une retouche de
`Atelier.icon`, le refaire sur un Mac avec Xcode 26 ou plus :

```sh
xcrun actool design/Atelier.icon --compile /tmp/icone --app-icon Atelier \
  --include-all-app-icons --output-partial-info-plist /tmp/icone/partial.plist \
  --target-device mac --minimum-deployment-target 26.0 --platform macosx
cp /tmp/icone/Assets.car src-tauri/icons/Assets.car
```

Le dossier `/tmp/icone` doit exister. Sous Linux, ce sont les images PNG de
`src-tauri/icons` qui servent.

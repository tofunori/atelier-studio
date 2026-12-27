# Atelier Studio — règles pour agents

App macOS Tauri 2 : chat multi-agents (CLIs claude/codex/opencode/antigravity/kimi via backend Rust `atelier-studio-server`) + atelier scientifique (galerie, éditeurs, PDF, browser, terminal). Utilisateur : Thierry (MSc glaciologie).

## Système de design — CONTRAIGNANT

Style sobre strict : **jamais d'emojis colorés dans l'UI, icônes = SVG monochromes fins (stroke 1.3–1.5), pas de gradients décoratifs.**

Toute valeur visuelle vient des tokens — **ne jamais inventer de valeur locale** :

- **Tailles de texte** : 10 / 11 / 12 / 13 / 15 px uniquement (`--fs-xs` à `--fs-xl` si définis). Pas de 9px, 12.5px, 14.5px.
- **Poids** : 400 (corps), 500 (accent léger), 600 (titres). Rien d'autre.
- **Rayons** : 6px (contrôles), 10px (cartes/panneaux/menus), 999px (pilules). Rien d'autre.
- **Espacement** : multiples de 4 (4/8/12/16/20/24). Paddings de panneaux : 16 ou 20.
- **Gris de texte** : 4 niveaux — `--fg` (contenu), `--fg2` (secondaire fort / `--text-secondary`), `--muted` (secondaire / `--text-muted`), `--muted2` (éteint / `--text-disabled`). Ne pas multiplier les gris au-delà.
- **Profondeur** : surfaces élevées (menus, popovers, modales) = fond + ombre douce (`0 4px 16px rgba(0,0,0,.25)` env.), pas une bordure de plus. Bordures 1px réservées aux séparateurs internes.
- **Typo** : `letter-spacing:-0.01em` sur les titres ; `font-variant-numeric:tabular-nums` sur tout chiffre aligné (heures, tailles, compteurs) ; interligne 1.5 corps, 1.3 titres.
- **Motion** : tout changement d'état visible transitionne en 120–150ms (opacity/transform). Jamais plus de 200ms. Respecter `prefers-reduced-motion`.
- **Thèmes** : toute couleur passe par les variables CSS — jamais de hex en dur dans un composant (exceptions existantes : sémantique ok/warn/erreur documentée dans App.css).
- **Boutons** : jamais de `<button>` nu hors `src/components/ui/` et `src/components/shadcn/` — utiliser `Button` (action textuelle), `IconButton` (icône seule) ou `RowButton` (rangée/chip/cellule/swatch/trigger cloné ; transmet ref et tous attributs natifs). Verrouillé par `css-contract.test.ts`.
- **Menus contextuels et déroulants** : jamais de menu fait main. React → `DropdownMenu` / `ContextMenu` / `Popover` de `src/components/ui/` (shadcn) ; galerie et éditeurs → la classe `.menu` du template (`.mi` pour les rangées). Modèle commun : fond `--bg-pop`/`--card`, **aucune bordure**, ombre `--elev`, rayon 10 (conteneur) / 6 (rangées), rangées 12 px poids 400, survol `--bg-ctl`/`--card2`, sélection = ✓ SVG à droite, destructif = `--status-error`, ouverture au **clic** (jamais au survol), 120-150 ms. Verrouillé par `css-contract.test.ts` (motifs `*menu*`, `*pop*`, `*dropdown*`) et `gallery/tests/unit/theme_contract.test.mts`.
- **Échelles Tailwind snappées** : dans `src/styles/shadcn.css`, `--radius-sm/md`→6px, `--radius-lg/xl`→10px, `--text-xs`→12px, `--text-sm`→13px — les classes nommées `rounded-*`/`text-xs/sm` restent donc dans le système, même dans du code généré par le CLI shadcn. Ombres d'overlay via `shadow-[var(--elevation-overlay)]`, voile de modale via `bg-[var(--scrim)]` (verrouillé aussi).

### Pièces communes : les réutiliser, jamais les refaire

- **Barre et pied** : toute surface a une barre de 44 px et, au besoin, un pied de 28 px. React → `SurfaceBar`, `PaneBar`, `SurfaceFoot` (`src/components/ui/SurfaceBar.tsx`), avec `SurfaceTabs` et `SurfaceRail`. Documents de la galerie et cahier → `.doc-bar` et `.doc-foot` de `gallery/assets/studio_bar.css`. Boutons de 28 px, icônes de 16 px. Ce qui est actif se voit à son fond, jamais à une couleur. Le pied dit où l'on est à gauche, l'état à droite.
- **Fenêtres** : `DialogSurface`, `ConfirmDialog` et `FormRows` de `src/components/ui/`. Une seule action pleine par fenêtre, et neutre.
- **Le reste** : vide → `EmptyState` ; erreur sur place → `InlineNotice` ; recherche → `SearchField` ; copier → `CopyButton` ; voir en grand → `src/components/Viewer.tsx`.
- **Feuilles de style** : les règles d'une surface vivent dans une feuille à côté de son composant, pas dans `App.css`.
- **Heures, durées, nombres** : `src/lib/dateText.ts`, `duration.ts`, `formatNumber.ts`, dans la langue de l'app et jamais dans celle du système.
- **Raccourcis, Mac et Linux** : `shortcutLabel("mod+K")` dans l'app ; dans une page de la galerie, écrire comme sur le Mac avec `data-keys` ou `keys()`, qui traduit ailleurs (« ⇧⌘Z » → « Ctrl+Maj+Z »).

## Règle Rust-first — CONTRAIGNANTE (décision 2026-08-16)

**Toute nouvelle implémentation backend s'écrit en Rust, jamais en Node.**
Le plan 065 est CLOS (2026-09-14) : `sidecar/` et `gallery/server/` n'existent
plus, le dépôt ne contient aucun runtime Node (verrouillé par
`scripts/check-backend-policy.mts`). Les contrats de l'ancienne chaîne KB
survivent en fixtures (`gallery/tests/kb_parity/` rejoué contre
`atelier-kb-rs`, `rust/crates/atelier-runtime/tests/fixtures/kb_node_oracle/`).
Une feature qui semble « plus vite en JS » se fait quand même en Rust
(`rust/crates/`), avec ses tests. Les outils externes (atelier-pdf, tectonic,
yt-dlp, ssh/gbrain, MinerU) se spawnent depuis Rust. Seule exception : le JavaScript
NAVIGATEUR (éditeurs `gallery/src/studio`, UI React) et les harnais de test
(`gallery/tests/*.mts`, `scripts/*.mts`) — c'est de l'interface et de
l'outillage, pas du runtime. En cas de doute : Rust.

## App iPhone (mobile-native/)

- L'app SwiftUI native `mobile-native/` est LE client mobile. Le client web `mobile/` (React/Tauri) est gelé depuis le 2026-09-28 : ni construit, ni livré, ni servi — ne pas y toucher.
- Swift ne compile pas sur Linux : valider par le job CI `mobile-native` (macOS, XcodeGen + XCTest sur simulateur) ou sur le Mac de Thierry. Ne jamais annoncer « ça compile » sans l'un des deux.
- Ne JAMAIS supprimer l'app de l'iPhone avant de réinstaller : les annotations et l'association au Mac vivent dans l'app. Installer par-dessus avec `mobile-native/scripts/install-iphone.sh` (signature dans `mobile-native/Config/Local.xcconfig`, jamais commitée).
- Passerelle côté Mac = `rust/crates/atelier-remote` (lancée par `src-tauri/src/remote_gateway.rs`, HTTPS Tailscale sur le port 8443). Le rendu riche du chat vient de `mobile-native/Renderer/` : régénérer son bundle après modification.
- Détails : `mobile-native/README.md`.

## Contraintes techniques

- **Mesures et régressions** · Le [guide de la PR 334](docs/performance/pr-334/README.md) relie chat, PDF, Zotero, Word, LaTeX, sauvegarde et reprise aux tests ciblés. Les mesures archivées se consultent hors ligne sans relancer les campagnes.

- **Éditeurs galerie (diff, versions, rewrap, commentaires) : lire docs/PIEGES_CONNUS.md AVANT de toucher `gallery/src/browser/diff_versions.ts` (source de `gallery/assets/diff_versions.js`), `latex_studio.html` ou `code_editor.html`**, puis lancer `npm run test:gallery:diff` (se fier au « ok », pas au nombre de tests ; obligatoire dès que `gallery/` change ; son étage A spawne `atelier-gallery-server`, résolu par `gallery/tests/gallery_server.mts`).

- **Build et relance de l'app : suivre docs/PROTOCOLE_RELANCE.md À LA LETTRE** — c'est la seule procédure (contrôles, arrêt de tauri-app et des serveurs du bundle, build, vérif du processus) ; ne jamais improviser ni relancer sans l'accord de Thierry. Installer l'app téléchargée : docs/INSTALLATION.md.

- `npx tsc --noEmit` et `npx vite build` doivent passer (ignorer `src/test_auto_review*.ts`).
- Contrat KB : `npm run test:kb:parity` (fixtures `gallery/tests/kb_parity/` contre `atelier-kb-rs`).
- Ne pas pusher sans demande explicite.
- `npm run tauri dev` ne survit PAS lancé depuis un harness d'agent — seul Thierry le lance depuis son terminal.
- La galerie vendorisée vit dans `gallery/` — toute modif galerie se commit ICI, jamais dans `~/Documents/cmux-gallery`. Son `assets/gallery_template.html` suit le MÊME système de design (tailles 10/11/12/13/15 + 18-34 display viewer, rayons 6/10, poids 500/600) ; on modifie toujours `gallery/`, jamais `src-tauri/gallery-dist/` (ignoré par git, recopié à chaque build) ; une modif du template se voit après rebuild et relance, et un `figures_index.html` déjà généré se met à jour au rescan.

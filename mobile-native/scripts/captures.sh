#!/usr/bin/env bash
# Photographie les écrans de l'app dans le simulateur, avec des données d'exemple.
# Usage : captures.sh <udid du simulateur> <chemin de AtelierNative.app> <dossier> [écran…]
set -euo pipefail
UDID="$1"; APP="$2"; OUT="$3"; shift 3
SCENES=("$@")
[ ${#SCENES[@]} -gt 0 ] || SCENES=(home home-quiet home-asleep home-tailscale chat chat-request chat-running chat-writing chat-asleep chat-notes chat-attach chat-settings chat-settings-old chat-models chat-panel new-chat new-chat-place new-chat-settings files files-filtered files-list files-filters files-folders files-projects files-partial files-waiting web-page figure figure-zone figure-remarks figure-actions compare search attach-to-chat articles articles-collection articles-plan articles-favorites articles-sort articles-file articles-marks article articles-search word word-review word-changes word-comment word-outline word-look word-rephrase tex tex-review tex-write tex-pdf tex-fault tex-versions tex-find tex-look tex-notes tex-note markdown table table-row notebook code-review pdf pdf-pen pdf-ink pdf-look pdf-text pdf-text-figure pdf-text-table pdf-text-note pdf-text-select pdf-text-look pdf-text-plan pdf-text-real pdf-text-real-code pdf-text-real-note pdf-text-real-table pdf-text-real-list pdf-find pdf-notes pdf-article pdf-note pdf-select calculations calculation calculation-stopped settings appearance)
# Le sombre se vérifie sur les écrans dont les couleurs diffèrent le plus.
DARK=" home chat chat-request chat-notes chat-settings new-chat-settings files files-filters files-folders figure word word-review tex tex-review table-row notebook pdf pdf-text pdf-text-figure pdf-text-table pdf-text-select pdf-note articles articles-sort articles-marks calculations calculation-stopped settings "
# Un article publié, pour le mode lecture : le simulateur le lit sur le Mac, l'app ne le contient pas.
PAPER="$(cd "$(dirname "$0")/../.." && pwd)/scripts/public-demo/papers/brms-2017.pdf"
ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Info.plist")"
mkdir -p "$OUT"
cold=""
xcrun simctl boot "$UDID" 2>/dev/null && cold=1 || true
xcrun simctl bootstatus "$UDID" -b >/dev/null
# La leçon du clavier (« Speed up your typing ») couvrirait les écrans où l'on écrit.
for prefs in com.apple.keyboard.preferences com.apple.Preferences; do
  xcrun simctl spawn "$UDID" defaults write "$prefs" DidShowContinuousPathIntroduction -bool true || true
done
xcrun simctl install "$UDID" "$APP"
xcrun simctl status_bar "$UDID" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3 || true
# La première page web d'un simulateur qui vient de démarrer a pris jusqu'à 55 s : on l'ouvre avant la première photo.
if [ -n "$cold" ]; then
  [[ "${SCENES[0]}" == pad* ]] && first=pad || first=word
  xcrun simctl launch "$UDID" "$ID" --example "$first" >/dev/null
  sleep 60
fi
for look in light dark; do
  xcrun simctl ui "$UDID" appearance "$look"
  for scene in "${SCENES[@]}"; do
    [ "$look" = light ] || [ $# -gt 0 ] || [[ "$DARK" == *" $scene "* ]] || continue
    begun=$SECONDS
    xcrun simctl launch --terminate-running-process "$UDID" "$ID" --example "$scene" --paper "$PAPER" >/dev/null
    # Un écran encore vide pèse presque rien : la machine n'a pas fini d'ouvrir l'app.
    # Celui de l'iPad a presque deux fois plus de points.
    [[ "$scene" == pad* ]] && least=200000 || least=110000
    # Un article publié se lit page par page, avec ses voisines : on attend d'être arrivé.
    # Un document est une page web : un clavier, une feuille ou un volet pèse assez lourd
    # pour que la photo passe alors que la page est encore blanche.
    case "$scene" in
      pdf-text-real*) pause=20 ;;
      word*|tex*|table*|markdown|notebook|code-review|pad) pause=10 ;;
      *) pause=4 ;;
    esac
    for try in 1 2 3 4 5; do
      sleep "$pause"
      xcrun simctl io "$UDID" screenshot --type=png "$OUT/$scene-$look.png" >/dev/null 2>&1
      [ "$(stat -f %z "$OUT/$scene-$look.png")" -lt "$least" ] || break
    done
    echo "$scene-$look : $((SECONDS - begun)) s, photo $try, $(stat -f %z "$OUT/$scene-$look.png") octets"
  done
done
xcrun simctl terminate "$UDID" "$ID" || true
ls "$OUT"

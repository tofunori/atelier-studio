#!/usr/bin/env bash
# Écrit de petits aperçus des captures dans la sortie, pour les regarder depuis
# le journal de la CI : une ligne « APERCU <nom> <morceau> » par bout de JPEG en
# base64. Les captures ne montrent que les données d'exemple de l'app.
# Usage : previews.sh <dossier des captures>
# Relire : previews.sh --read <journal> <dossier>
set -euo pipefail
if [ "$1" = "--read" ]; then
  mkdir -p "$3"
  sed -n 's/^.*APERCU \([a-z0-9-]*\) \([A-Za-z0-9+/=]*\).*$/\1 \2/p' "$2" | awk -v out="$3" '{ print $2 > (out "/" $1 ".b64") }'
  for piece in "$3"/*.b64; do base64 -d "$piece" > "${piece%.b64}.jpg"; rm "$piece"; done
  exit 0
fi
WORK="$(mktemp -d)"
for picture in "$1"/*.png; do
  name="$(basename "$picture" .png)"
  # L'iPad est photographié debout, la page couchée : on la redresse.
  case "$name" in
    pad-portrait-* | pad-column-*) turn=0; side=1300 ;;
    pad-*) turn=270; side=1300 ;;
    *) turn=0; side=1100 ;;
  esac
  sips -Z "$side" -r "$turn" -s format jpeg -s formatOptions 50 "$picture" --out "$WORK/$name.jpg" >/dev/null
  base64 -i "$WORK/$name.jpg" | tr -d '\n' | fold -w 4000 | while IFS= read -r line || [ -n "$line" ]; do echo "APERCU $name $line"; done
done

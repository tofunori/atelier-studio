#!/usr/bin/env bash
# Sur le runner de publication sans clé de signature. Le .dmg est distribué
# manuellement. Seules les archives de mise à jour entrent dans latest.json.
#   updater-manifest.sh <tag> <dossier complet> <owner/repo> [tauri.conf.json]
set -euo pipefail

tag="${1:?tag manquant}"
dir="${2:?dossier des paquets manquant}"
repo="${3:?dépôt owner/nom manquant}"
config="${4:-src-tauri/tauri.conf.json}"
version="${tag#v}"
base="https://github.com/$repo/releases/download/$tag"
fail() { echo "updater-manifest : $1" >&2; exit 1; }

[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "tag invalide"
[[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || fail "dépôt invalide"
[[ $(jq -er '.version' "$config") == "$version" ]] || fail "version inattendue"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
jq -er '.plugins.updater.pubkey' "$config" | base64 --decode > "$tmp/updater.pub"

mac=Atelier_aarch64.app.tar.gz
prefix="Atelier_${version}"
dmg="${prefix}_aarch64.dmg"
xdeb="${prefix}_amd64.deb"
xapp="${prefix}_amd64.AppImage"
adeb="${prefix}_arm64.deb"
aapp="${prefix}_aarch64.AppImage"
platforms='{}'

require_file() {
  [[ -f "$dir/$1" && ! -L "$dir/$1" && -s "$dir/$1" ]] || fail "pièce absente ou vide ($1)"
}
add() {
  local name=$1
  shift
  require_file "$name"
  require_file "$name.sig"
  base64 --decode < "$dir/$name.sig" > "$tmp/check.minisig"
  minisign -V -q -p "$tmp/updater.pub" -m "$dir/$name" -x "$tmp/check.minisig"
  for key in "$@"; do
    platforms="$(jq --arg k "$key" --arg url "$base/$name" --rawfile sig "$dir/$name.sig" \
      '. + {($k): {url: $url, signature: ($sig | rtrimstr("\n"))}}' <<<"$platforms")"
  done
}

# Une seule version par plateforme. L'absence complète d'une variante Linux
# est permise si sa compilation a échoué, une paire incomplète ne l'est pas.
shopt -s nullglob dotglob
for file in "$dir"/*; do
  name="${file##*/}"
  case "${name%.sig}" in
    "$mac"|"$xdeb"|"$xapp"|"$adeb"|"$aapp") ;;
    "$dmg") [[ "$name" == "$dmg" ]] || fail "signature DMG inattendue" ;;
    *) fail "pièce inattendue ($name)" ;;
  esac
  require_file "$name"
done
require_file "$dmg"
add "$mac" darwin-aarch64-app darwin-aarch64
if [[ -e "$dir/$xapp" || -e "$dir/$xapp.sig" || -e "$dir/$xdeb" || -e "$dir/$xdeb.sig" ]]; then
  add "$xapp" linux-x86_64-appimage linux-x86_64
  add "$xdeb" linux-x86_64-deb
fi
if [[ -e "$dir/$aapp" || -e "$dir/$aapp.sig" || -e "$dir/$adeb" || -e "$dir/$adeb.sig" ]]; then
  add "$aapp" linux-aarch64-appimage linux-aarch64
  add "$adeb" linux-aarch64-deb
fi

jq -n --arg v "$version" --arg tag "$tag" --arg repo "$repo" \
  --arg date "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --argjson p "$platforms" \
  '{version: $v,
    notes: ("https://github.com/" + $repo + "/releases/tag/" + $tag),
    pub_date: $date,
    platforms: $p}'

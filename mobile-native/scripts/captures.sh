#!/usr/bin/env bash
# Photographie les écrans de l'app dans le simulateur, avec des données d'exemple.
# Usage : captures.sh <udid du simulateur> <chemin de AtelierNative.app> <dossier> [écran…]
set -euo pipefail
UDID="$1"; APP="$2"; OUT="$3"; shift 3
SCENES=("$@")
[ ${#SCENES[@]} -gt 0 ] || SCENES=(home home-quiet home-asleep chat chat-request chat-running chat-writing chat-asleep chat-attach chat-settings chat-panel new-chat new-chat-place files gallery folder documents figure figure-zone figure-remarks figure-actions compare search attach-to-chat articles calculations settings appearance)
ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Info.plist")"
mkdir -p "$OUT"
xcrun simctl boot "$UDID" 2>/dev/null || true
xcrun simctl bootstatus "$UDID" -b >/dev/null
xcrun simctl install "$UDID" "$APP"
xcrun simctl status_bar "$UDID" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3 || true
for look in light dark; do
  xcrun simctl ui "$UDID" appearance "$look"
  for scene in "${SCENES[@]}"; do
    xcrun simctl launch --terminate-running-process "$UDID" "$ID" --example "$scene" >/dev/null
    sleep 4
    xcrun simctl io "$UDID" screenshot --type=png "$OUT/$scene-$look.png" >/dev/null 2>&1
  done
done
xcrun simctl terminate "$UDID" "$ID" || true
ls "$OUT"

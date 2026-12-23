#!/bin/bash
# ESSAI TEMPORAIRE : la vraie app sur un vrai Mac, clic sur ses notifications.
set -u
cd "$(dirname "$0")"
NOTES=/tmp/atelier-essai.log; ORDRES=/tmp/atelier-essai.cmd; ERR=/tmp/atelier.err
titre() { printf '\n===== %s (%s) =====\n' "$1" "$(date +%T)"; }
ordre() { printf '%s\n' "$1" > $ORDRES.tmp; mv $ORDRES.tmp $ORDRES; sleep "${2:-1.2}"; }
notes() { [ -f $NOTES ] && { cat $NOTES; : > $NOTES; }; }
nc() { osascript -l JavaScript nc.js "$@" 2>&1; }
devant() { osascript -e 'tell application "System Events" to get name of first process whose frontmost is true' 2>&1; }
photo() { screencapture -x -t jpg "/tmp/$1.jpg" && sips -Z 1200 -s formatOptions 30 "/tmp/$1.jpg" > /dev/null 2>&1; echo "@@@ $1"; base64 -i "/tmp/$1.jpg" | fold -w 180; echo "@@@ fin $1"; }
finder() { osascript -e 'tell application "Finder" to activate'; sleep 0.8; echo "devant : $(devant)"; }
etat='({focus: document.hasFocus(), accueil: !!document.querySelector(".ph-screen"), onglet: [...document.querySelectorAll("[class*=title]")].map(e => e.textContent.trim()).filter(Boolean)[0] ?? null})'
lance() { : > $ERR; open --stderr $ERR --stdout /tmp/atelier.out /Applications/Atelier.app; }
clique() { # clique <texte> : clic de souris au milieu de la bannière qui contient ce texte
  local ou i; for i in 1 2 3 4 5 6; do ou=$(nc ou "$1"); case "$ou" in [0-9]*) break;; esac; sleep 0.4; done
  echo "bannière « $1 » en $ou"; case "$ou" in [0-9]*) /tmp/clic $ou; echo "clic";; esac
}
juge() { # juge <nom> <fil attendu>
  echo "devant : $(devant)"; ordre "js $etat"; local r; r=$(notes); echo "$r"
  if echo "$r" | grep -q "\"onglet\":\"$2\"" && devant | grep -qiE "tauri-app|Atelier"; then echo "RESULTAT $1 : OK"; else echo "RESULTAT $1 : ECHEC"; fi
}

titre "Machine"; sw_vers; csrutil status; id -un
sudo sqlite3 "/Library/Application Support/com.apple.TCC/TCC.db" "select service, client, auth_value from access" 2>&1 | grep -iE "accessib|post|apple|screen" | head -20
swiftc -O clic.swift -o /tmp/clic || exit 1
node seed.cjs
rm -f $NOTES $ORDRES

arrete() { killall tauri-app 2>/dev/null; for i in 1 2 3 4 5 6 7 8 9 10; do pgrep -x tauri-app > /dev/null || break; sleep 0.3; done; }
statut() { grep -oE "authorization=UNAuthorizationStatus\([0-9]\)|granted=[a-z]+|authorization error" $ERR | tail -2 | tr '\n' ' '; echo; }
demande() { # lance, répond « Autoriser » à la demande si elle paraît
  lance; sleep 7; notes; nc arbre | head -40; photo "$1"
  for motif in "Allow" "Autoriser"; do nc action "Atelier" "^(Name:)?$motif"; done; sleep 1.5; statut
}
titre "Avant tout"; bash permission.sh reveille; bash permission.sh etat | head -8
titre "Premier lancement et permission"; demande permission
if ! grep -q "granted=true" $ERR; then
  titre "Permission donnée par les réglages"; arrete; bash permission.sh force; lance; sleep 7; statut
fi
notes; echo "devant : $(devant)"; ordre "js $etat"; notes

titre "Clic, Atelier ouvert derrière le Finder"
finder; ordre "envoie thread:th-fig3 Refaire la figure 3" 0.6; notes
clique "Refaire la figure 3"; sleep 2; juge "clic derrière" "Refaire la figure 3"; photo apres-clic

titre "Clic, fenêtre réduite dans le Dock"
osascript -e 'tell application "System Events" to tell process "tauri-app" to set value of attribute "AXMinimized" of window 1 to true' 2>&1; sleep 1.2
finder; ordre "envoie thread:th-coauteur Réponses au coauteur" 0.6; notes
clique "Réponses au coauteur"; sleep 2; juge "fenêtre réduite" "Réponses au coauteur"
echo "encore réduite : $(osascript -e 'tell application "System Events" to tell process "tauri-app" to get value of attribute "AXMinimized" of window 1' 2>&1)"; photo reduite

titre "Clic plus tard, dans le centre de notifications"
finder; ordre "envoie thread:th-fig3 Refaire la figure 3" 9; notes; nc ou "Refaire la figure 3"
osascript -e 'tell application "System Events" to tell process "ControlCenter" to click (first menu bar item of menu bar 1 whose description is "Clock")' 2>&1; sleep 2; photo centre
clique "Refaire la figure 3"; sleep 2; juge "clic plus tard" "Refaire la figure 3"; photo apres-centre

titre "Clic, Atelier masqué (⌘H)"
osascript -e 'tell application "System Events" to set visible of first process whose name is "tauri-app" to false' 2>&1; sleep 0.8
finder; ordre "envoie thread:th-tendance Vérifier la tendance"; notes
clique "Vérifier la tendance"; sleep 2; juge "app masquée" "Vérifier la tendance"

titre "Clic qui relance Atelier"
finder; ordre "envoie thread:th-coauteur Réponses au coauteur" 0.7; ordre "quitte" 0.2
for i in 1 2 3 4 5 6 7 8 9 10; do pgrep -x tauri-app > /dev/null || break; sleep 0.2; done
echo "app encore là : $(pgrep -x tauri-app || echo non)"; notes; photo quittee
clique "Réponses au coauteur"; sleep 9; notes; echo "relancée : $(pgrep -x tauri-app || echo non)"
juge "app relancée par le clic" "Réponses au coauteur"; photo relancee

titre "Réponse complète, finie en arrière-plan"
pgrep -x tauri-app > /dev/null || { lance; sleep 9; }
osascript -e 'tell application "System Events" to set frontmost of (first process whose name is "tauri-app") to true'; sleep 1
ordre 'js (await (async () => { const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const fil = (t) => [...document.querySelectorAll(".pnav-row .title")].find((e) => e.textContent.trim() === t)?.closest("button"); fil("Vérifier la tendance")?.click(); await wait(900); const c = document.querySelector("textarea"); c.focus(); document.execCommand("insertText", false, "Refais le calcul."); await wait(300); c.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true })); await wait(1200); fil("Refaire la figure 3")?.click(); await wait(500); return { reste: c.value }; })())' 4
notes; finder; sleep 6; nc arbre | head -20; photo fin-de-tour
clique "Vérifier la tendance"; sleep 2; juge "réponse finie" "Vérifier la tendance"

titre "Bouton Tester, Atelier devant"
ordre 'js (await window.__TAURI_INTERNALS__.invoke("notification_send", { title: "Atelier Studio", body: "Notification de test", target: "" }).then(() => "envoyée", (e) => "refus : " + e))' 1.5
notes; echo "devant : $(devant)"; nc arbre | grep -c "Notification de test"; photo tester

titre "Journal de l'app"; tail -30 $ERR

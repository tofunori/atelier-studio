#!/bin/bash
# ESSAI TEMPORAIRE : pourquoi ce Mac refuse les notifications, puis les permettre (machine jetable de la CI).
UID_=$(id -u); NC=com.apple.notificationcenterui.agent; UN=com.apple.usernoted
etat() {
  echo "--- processus"; pgrep -lf "usernoted|NotificationCenter" | cut -c1-160
  echo "--- agents désactivés"; launchctl print-disabled gui/$UID_ 2>&1 | grep -iE "notif|usernote"
  for a in $NC $UN; do echo "--- $a"; launchctl print gui/$UID_/$a 2>&1 | grep -E "state|last exit|path|Could not" | head -5; done
  echo "--- préférences"; python3 -I - <<'PY'
import plistlib, os
p = os.path.expanduser('~/Library/Preferences/com.apple.ncprefs.plist')
try: d = plistlib.load(open(p, 'rb'))
except Exception as e: print('illisible', e); raise SystemExit
print({k: (v if not isinstance(v, (list, dict, bytes)) else type(v).__name__ + str(len(v))) for k, v in d.items()})
for a in d.get('apps', []):
    b = a.get('bundle-id', '')
    if 'atelier' in b.lower() or 'ScriptEditor' in b or 'script' in b.lower(): print({k: v for k, v in a.items() if not isinstance(v, bytes)})
PY
}
journal() {
  sudo log show --last "${1:-1m}" --style compact --info --predicate 'process == "usernoted" OR process == "NotificationCenter" OR subsystem CONTAINS[c] "usernotifications" OR subsystem CONTAINS[c] "unc"' 2>/dev/null \
    | grep -iE "atelier|not allowed|den(y|ied)|authoriz|prompt" | cut -c1-420 | tail -40
}
force() { # permet Atelier comme le ferait l'interrupteur des Réglages : bannière, son, pastille
  python3 -I - <<'PY'
import plistlib, os
p = os.path.expanduser('~/Library/Preferences/com.apple.ncprefs.plist')
d = plistlib.load(open(p, 'rb'))
for a in d.get('apps', []):
    if 'atelier' in a.get('bundle-id', '').lower():
        print('avant', a.get('flags'), a.get('auth')); a['flags'] = 41951246; a['auth'] = 7; print('après', a['flags'])
plistlib.dump(d, open(p, 'wb'), fmt=plistlib.FMT_BINARY)
PY
  killall cfprefsd usernoted NotificationCenter 2>&1; sleep 3
}
oublie() { # comme si Atelier n'avait jamais demandé
  python3 -I - <<'PY'
import plistlib, os
p = os.path.expanduser('~/Library/Preferences/com.apple.ncprefs.plist')
d = plistlib.load(open(p, 'rb'))
d['apps'] = [a for a in d.get('apps', []) if 'atelier' not in a.get('bundle-id', '').lower()]
plistlib.dump(d, open(p, 'wb'), fmt=plistlib.FMT_BINARY)
PY
  killall cfprefsd usernoted NotificationCenter 2>&1; sleep 3
}
reveille() {
  for a in $NC $UN; do launchctl enable gui/$UID_/$a; done
  launchctl bootstrap gui/$UID_ /System/Library/LaunchAgents/com.apple.notificationcenterui.plist 2>&1
  launchctl bootstrap gui/$UID_ /System/Library/LaunchAgents/com.apple.usernoted.plist 2>&1
  launchctl kickstart -k gui/$UID_/$NC 2>&1; sleep 3
}
"$@"

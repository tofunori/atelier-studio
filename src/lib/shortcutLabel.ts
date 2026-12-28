// Écriture d'un raccourci clavier selon la plateforme : « mod+shift+P » donne
// ⇧⌘P sur Mac et Ctrl+Maj+P ailleurs. Les raccourcis eux-mêmes sont câblés
// dans App.tsx (primaryMod : ⌘ sur Mac, Ctrl sous Linux et Windows).
import { t } from "./i18n";

import { formatShortcut, onMac } from "./formatShortcut";
export { onMac };

export function shortcutLabel(keys: string, mac = onMac()): string {
  return formatShortcut(keys, mac, t("shortcut.shift"));
}

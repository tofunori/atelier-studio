// Écriture d'un raccourci clavier selon la plateforme : « mod+shift+P » donne
// ⇧⌘P sur Mac et Ctrl+Maj+P ailleurs. Les raccourcis eux-mêmes sont câblés
// dans App.tsx (primaryMod : ⌘ sur Mac, Ctrl sous Linux et Windows).
import { t } from "./i18n";

export const onMac = () => typeof navigator === "undefined" || !/Linux|Win/i.test(navigator.platform);

export function shortcutLabel(keys: string, mac = onMac()): string {
  const parts = keys.split("+");
  const key = parts.pop() ?? "";
  const has = (mod: string) => parts.includes(mod);
  if (mac) return `${has("alt") ? "⌥" : ""}${has("shift") ? "⇧" : ""}${has("mod") ? "⌘" : ""}${key}`;
  return [has("mod") && "Ctrl", has("alt") && "Alt", has("shift") && t("shortcut.shift"), key]
    .filter(Boolean).join("+");
}

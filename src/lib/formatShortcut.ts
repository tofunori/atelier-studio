export const onMac = () => typeof navigator === "undefined" || !/Linux|Win/i.test(navigator.platform);

export function formatShortcut(keys: string, mac: boolean, shift: string): string {
  const parts = keys.split("+");
  const key = parts.pop() ?? "";
  const has = (mod: string) => parts.includes(mod);
  if (mac) return `${has("alt") ? "⌥" : ""}${has("shift") ? "⇧" : ""}${has("mod") ? "⌘" : ""}${key}`;
  return [has("mod") && "Ctrl", has("alt") && "Alt", has("shift") && shift, key]
    .filter(Boolean).join("+");
}

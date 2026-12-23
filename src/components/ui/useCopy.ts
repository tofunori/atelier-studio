// Copier, dit de la même façon partout : le bouton qui copie le dit lui-même le
// temps de le lire (`useCopy`, `CopyButton`) ; un menu, qui se referme, laisse un
// message (`copyText`). Un refus du presse-papiers se dit toujours, au lieu de
// passer pour une copie.
import { useCallback, useEffect, useState } from "react";
import { t } from "../../lib/i18n";
import { showError, showSuccess } from "./toast";

const SAID_MS = 1600;

async function write(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    void showError(t("action.copy-failed"));
    return false;
  }
}

/** Depuis un menu : le message dit ce que le menu refermé ne peut plus dire. */
export async function copyText(text: string): Promise<void> {
  if (await write(text)) void showSuccess(t("action.copied"));
}

/** Depuis un bouton : `copied` est vrai le temps de montrer que c'est fait. */
export function useCopy(): { copied: boolean; copy: (text: string) => void } {
  // un nombre, et non un oui : recopier relance le délai
  const [said, setSaid] = useState(0);
  useEffect(() => {
    if (!said) return;
    const timer = window.setTimeout(() => setSaid(0), SAID_MS);
    return () => window.clearTimeout(timer);
  }, [said]);
  const copy = useCallback((text: string) => {
    void write(text).then((done) => setSaid((n) => (done ? n + 1 : 0)));
  }, []);
  return { copied: said > 0, copy };
}

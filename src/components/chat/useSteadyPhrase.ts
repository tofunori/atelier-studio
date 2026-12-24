import { useEffect, useState } from "react";
import type { ActivityIcon } from "./toolPresentation";

/** Le temps de lire une phrase, et celui qu'une attente doit durer pour se dire. */
const READ_MS = 400;

/** Ce qu'une étape en cours dit d'elle-même. Des données seules : la phrase
 * retenue se redessine telle quelle quand la suivante attend son tour. */
export type LivePhrase = {
  key: string;
  label: string;
  /** Rien ne tourne : l'agent réfléchit ou n'a pas encore répondu. */
  idle?: boolean;
  /** Attend une réponse de l'utilisateur : se dit tout de suite. */
  now?: boolean;
  /** Une commande passe en mono, entre ces deux morceaux de phrase. */
  pre?: string;
  code?: string;
  post?: string;
  /** Sans icône : les trois grains. */
  icon?: ActivityIcon;
  /** Début de l'appel, pour son chrono. */
  since?: number;
  /** Place de la pensée qui s'écrit, dans les actions de la ligne. */
  at?: number;
};

/** Vrai une fois que `key` a duré le temps d'une lecture. */
function useLasted(key: string): boolean {
  const [lasted, setLasted] = useState("");
  useEffect(() => {
    if (!key) return;
    const timer = window.setTimeout(() => setLasted(key), READ_MS);
    return () => window.clearTimeout(timer);
  }, [key]);
  return key !== "" && lasted === key;
}

/** Une rafale d'outils de 40 ms ferait clignoter la ligne : une phrase reste
 * affichée le temps d'être lue, et une attente ne se dit que si elle dure.
 * `turn` avance à chaque phrase affichée. */
export function useSteadyPhrase(next: LivePhrase | null): { phrase: LivePhrase | null; turn: number } {
  const [shown, setShown] = useState({ phrase: next, turn: 0 });
  const current = shown.phrase;
  // Deux temps séparés : les trous d'une rafale ne retardent pas la suivante.
  const pausing = !!next?.idle && !!current && !current.idle;
  const read = useLasted(current ? `${shown.turn}` : "");
  const lasting = useLasted(pausing ? `${shown.turn}>${next.key}` : "");
  const free = !next || !current || next.now || next.key === current.key || (pausing ? lasting : read);
  if (!free) return shown;
  const turn = next?.key === current?.key ? shown.turn : shown.turn + 1;
  if (JSON.stringify(next) !== JSON.stringify(current)) setShown({ phrase: next, turn });
  return { phrase: next, turn };
}

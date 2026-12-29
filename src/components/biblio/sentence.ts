// La phrase d'un article que cite un Word. L'article s'ouvre aussitôt ; un agent
// lit son texte et rend la phrase (`zoteroPhrase`), ou dit qu'il n'y en a pas.
import { loadSettings, type Settings } from "../../lib/settings";
import { ask } from "./store";
import type { LibraryItem, PassageTarget } from "./types";

/** Le serveur laisse 90 s à l'agent, une fois l'article lu. */
const PATIENCE = 120_000;

type Answer = Required<Pick<PassageTarget, "sentence">> & Pick<PassageTarget, "page" | "quote" | "reason">;

/** Trouvée, une phrase ne se redemande plus ; le reste se redemande au clic. */
const found = new Map<string, Answer>();
const seeking = new Map<string, Promise<Answer>>();

async function seek(pdf: string, cited: PassageTarget["cited"], model: Settings["phraseAssist"]): Promise<Answer> {
  const { state, page, quote, error } = await ask({ type: "zoteroPhrase", pdf, cited, ...model }, PATIENCE);
  if (state === "found" && quote) return { sentence: "found", page, quote };
  return state === "none" ? { sentence: "none", page } : { sentence: "failed", reason: error };
}

/** Où ouvrir l'article : à la phrase si on la connaît. Sinon `onAnswer` dira où. */
export function aimSentence(item: LibraryItem, target: PassageTarget, onAnswer: (target: PassageTarget) => void): PassageTarget {
  const { cited } = target;
  if (!cited?.cite || !cited.claim.includes(cited.cite) || !item.pdf) return target;
  const aimed = { ...target, key: item.key };
  const model = loadSettings().phraseAssist;
  const id = JSON.stringify([item.pdf.key, cited, model]);
  const known = found.get(id);
  if (known) return { ...aimed, ...known };
  let answer = seeking.get(id);
  if (!answer) {
    answer = seek(item.pdf.key, cited, model);
    seeking.set(id, answer);
    void answer.then((got) => {
      seeking.delete(id);
      if (got.sentence === "found") found.set(id, got);
    });
  }
  void answer.then((got) => onAnswer({ ...aimed, ...got }));
  return { ...aimed, sentence: "seeking" };
}

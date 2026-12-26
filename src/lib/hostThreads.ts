import type { Thread } from "./ws";

/** La liste du serveur est prioritaire. Les fils nés dans la fenêtre restent
 * en tête tant qu'ils n'y figurent pas. L'affichage, la file d'envoi et la
 * persistance doivent voir exactement les mêmes fils locaux. */
export function indexHostThreads(threads: Thread[], drafts: Thread[]) {
  const threadsById = new Map<string, Thread>();
  for (const thread of threads) threadsById.set(thread.id, thread);
  const localThreads = drafts.filter(draft => !threadsById.has(draft.id));
  for (const draft of localThreads) threadsById.set(draft.id, draft);
  const allThreads = localThreads.length ? [...localThreads, ...threads] : threads;
  return { allThreads, localThreads, threadsById };
}

// Envoyer un message dont une image n'est pas encore enregistrée : il attend
// dans son champ, et part de lui-même quand elle l'est.
import { useEffect } from "react";
import { useThreadOverlay } from "./useThreadState";

type Image = { imageUrl?: string; saving?: boolean };

/** Rend `true` quand le message doit attendre ; `send` sera alors rappelé avec
 *  lui. Il n'attend plus si on change de conversation, ou si l'image attendue
 *  a été retirée ou refusée : il reste dans le champ, à renvoyer. */
export function useAwaitedImages<T>(scope: string | null, images: Image[], send: (message: T) => void): (message: T) => boolean {
  const [held, hold] = useThreadOverlay<{ message: T; urls: (string | undefined)[] }>(scope);
  useEffect(() => {
    if (!held || images.some((image) => image.saving)) return;
    hold(null);
    if (held.urls.every((url) => images.some((image) => image.imageUrl === url))) send(held.message);
  });
  return (message) => {
    const urls = images.filter((image) => image.saving).map((image) => image.imageUrl);
    if (urls.length) hold({ message, urls });
    return urls.length > 0;
  };
}

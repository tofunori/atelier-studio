import { useEffect, useState } from "react";
import { localImagePreviewUrl } from "../lib/localImage";

/** Adresse où montrer une image : son aperçu encore en mémoire, sinon le
 *  fichier, lu sur le disque. `missing` : ni l'un ni l'autre ne s'affiche. */
export function useLocalImage(path: string | undefined, preview?: string) {
  const [read, setRead] = useState<{ path: string; url?: string } | null>(null);
  // Adresses que le navigateur n'a pas su afficher (galerie relancée ailleurs, fichier abîmé).
  const [dead, setDead] = useState<string[]>([]);
  const known = preview && !dead.includes(preview) ? preview : undefined;
  useEffect(() => {
    if (known || !path) return;
    let alive = true;
    let made: string | undefined;
    localImagePreviewUrl(path).then((url) => {
      if (url.startsWith("blob:")) made = url;
      if (alive) setRead({ path, url });
      else if (made) URL.revokeObjectURL(made);
    }, () => { if (alive) setRead({ path }); });
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [known, path]);
  const done = read?.path === path ? read : null;
  const url = known ?? (done?.url && !dead.includes(done.url) ? done.url : undefined);
  return {
    url,
    missing: !url && (!path || done !== null),
    onError: () => { if (url) setDead((urls) => [...urls, url]); },
  };
}

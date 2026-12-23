import { useCallback, useEffect, useState } from "react";
import { localImagePreviewUrl } from "../lib/localImage";

/** Adresse affichable d'une image du disque, ou celle qu'on a déjà en main.
 *  `broken` se branche sur `onError` : une adresse empruntée qui ne répond plus
 *  fait relire le fichier ; `failed` quand il ne reste rien à montrer. */
export function useLocalImage(path: string | null | undefined, known?: string | null): {
  url: string | null;
  failed: boolean;
  broken: () => void;
} {
  const [lost, setLost] = useState<string | null>(null);
  const [read, setRead] = useState<{ path: string; url: string | null } | null>(null);
  const borrowed = known && known !== lost ? known : null;

  useEffect(() => {
    if (borrowed || !path) return;
    let disposed = false;
    let owned: string | null = null;
    void localImagePreviewUrl(path).then((url) => {
      if (url.startsWith("blob:")) owned = url;
      if (disposed) { if (owned) URL.revokeObjectURL(owned); return; }
      setRead({ path, url });
    }).catch(() => { if (!disposed) setRead({ path, url: null }); });
    return () => {
      disposed = true;
      if (owned) URL.revokeObjectURL(owned);
    };
  }, [borrowed, path]);

  const mine = path && read?.path === path ? read : null;
  const broken = useCallback(() => {
    if (borrowed) setLost(borrowed);
    else if (path) setRead({ path, url: null });
  }, [borrowed, path]);
  return {
    url: borrowed ?? mine?.url ?? null,
    failed: !borrowed && (!path || mine?.url === null),
    broken,
  };
}

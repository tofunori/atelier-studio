// La visionneuse d'images de l'app, montée une fois et chargée au premier clic.
import { lazy, Suspense, useEffect, useState } from "react";
import { onOpenPicture, type OpenedPictures } from "../lib/pictures";

const PictureViewer = lazy(() => import("./PictureViewer").then((m) => ({ default: m.PictureViewer })));

export function PictureHost() {
  const [opened, setOpened] = useState<OpenedPictures | null>(null);
  useEffect(() => onOpenPicture(setOpened), []);
  if (!opened) return null;
  const { pictures, start, opener, focus } = opened;
  return (
    <Suspense fallback={null}>
      <PictureViewer pictures={pictures} start={start} over={opener.closest(".qa-layer") != null}
        onClose={() => { setOpened(null); if (focus.isConnected) focus.focus({ preventScroll: true }); }} />
    </Suspense>
  );
}

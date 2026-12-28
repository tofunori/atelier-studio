// La première fois : l'extension à poser dans Zotero. Ce qu'on a demandé se fait
// dès qu'elle est là, et la fenêtre se ferme d'elle-même.
import { Button } from "../ui/Button";
import { DialogSurface } from "../ui/DialogSurface";
import { strings } from "./biblioModel";

export type ExtensionNeeded = {
  /** Ce qui se fera ensuite. */
  why: string;
  /** Le fichier est montré : Atelier guette l'extension. */
  waiting: boolean;
  onShow: () => void;
  onClose: () => void;
};

export function ExtensionSetup({ setup }: { setup: ExtensionNeeded | null }) {
  const s = strings();
  if (!setup) return null;
  const { why, waiting, onShow, onClose } = setup;
  return (
    <DialogSurface
      open
      size="s"
      title={s.setup}
      description={why}
      onOpenChange={(open) => { if (!open) onClose(); }}
      footerStart={waiting && <span className="biblio-waiting" role="status">{s.setupWaiting}</span>}
      footer={<Button variant="primary" onClick={onShow}>{s.setupFile}</Button>}
    >
      <ol className="biblio-steps">{s.setupSteps.map((step) => <li key={step}>{step}</li>)}</ol>
    </DialogSurface>
  );
}

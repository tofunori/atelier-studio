// La première fois : l'extension à poser dans Zotero. La recherche part dès
// qu'elle est là, et la fenêtre se ferme d'elle-même.
import { Button } from "../ui/Button";
import { DialogSurface } from "../ui/DialogSurface";
import { strings } from "./biblioModel";
import type { How } from "./pdfSearch";

export function PdfsSetup({ count, onHow, onClose }: { count: number; onHow: (how: How) => void; onClose: () => void }) {
  const s = strings();
  return (
    <DialogSurface
      open
      size="s"
      title={s.setup}
      description={s.setupWhy(count)}
      onOpenChange={(open) => { if (!open) onClose(); }}
      footerStart={<Button variant="ghost" onClick={() => onHow("hand")}>{s.setupSkip}</Button>}
      footer={<Button variant="primary" onClick={() => onHow("setup")}>{s.setupFile}</Button>}
    >
      <ol className="biblio-steps">{s.setupSteps.map((step) => <li key={step}>{step}</li>)}</ol>
    </DialogSurface>
  );
}

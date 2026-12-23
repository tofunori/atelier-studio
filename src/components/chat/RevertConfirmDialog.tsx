// Confirmation du « Revert : rembobiner » (audit du 2026-10-18, problème 3).
// Rembobiner tronque le fil et, si le tour a un checkpoint, remet ses fichiers
// dans leur état d'avant le tour : l'action ne part plus sur un simple clic.
// Le même dialogue sert au second temps, quand le serveur signale des
// fichiers modifiés APRÈS la fin du tour (`revertNeedsConfirm`) : la liste est
// montrée et rien n'est écrasé sans un « oui » explicite.
import { t } from "../../lib/i18n";
import { FilePath } from "../FilePath";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import "./RevertConfirmDialog.css";

const MAX_PATHS = 8;

export function RevertConfirmDialog({ paths = [], ...question }: {
  title: string;
  description: string;
  confirmLabel: string;
  paths?: string[];
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const hidden = paths.length - MAX_PATHS;
  return (
    <ConfirmDialog destructive {...question}>
      {paths.length > 0 && (
        <ul className="revert-paths" aria-label={t("chat.revert-paths")}>
          {paths.slice(0, MAX_PATHS).map((path) => <li key={path}><FilePath path={path} /></li>)}
          {hidden > 0 && <li>{t("chat.revert-paths-more", { count: hidden })}</li>}
        </ul>
      )}
    </ConfirmDialog>
  );
}

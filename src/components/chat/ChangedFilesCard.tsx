// Carte « N fichiers modifiés » en fin de tour (plan hermes-work-display,
// phase 2, tâche 5) : liste enrichie (icône + chemin + +N/−M par fichier)
// au-dessus de la capsule résultat. N'ouvre AUCUN diff par elle-même — le
// clic d'une ligne et le lien « Voir le diff » délèguent à `DoneDiffToggle`
// (aucune logique de requête gitDiff dupliquée ici) ; le diff d'un fichier
// s'affiche SOUS sa ligne (demande Thierry 2026-08-21).
import type { ReactNode } from "react";
import { RowButton } from "../ui";
import { FileTypeIcon, Tick } from "./toolPresentation";
import { t } from "../../lib/i18n";
import type { ChangedFile } from "./changedFiles";

/** Le compte seul : en tête de la carte, ou dans la ligne de pied d'une
 * réponse, à côté de l'heure. */
export function ChangedFilesCount({ count }: { count: number }) {
  return (
    <span className="changed-files-count">
      {count === 1 ? t("chat.files-modified-one") : t("chat.files-modified", { count })}
    </span>
  );
}

export function ChangedFilesCard({ files, onToggleFile, canDiff, openPaths, renderFileDiff, headless = false }: {
  files: ChangedFile[];
  /** le compte vit déjà dans la ligne de pied de la réponse */
  headless?: boolean;
  /** un chemin sans diff possible reste une ligne inerte plutôt qu'un clic
   * qui resterait bloqué sur « Chargement… » */
  canDiff?: (path: string) => boolean;
  /** ouvre/ferme le diff d'UN fichier ; null quand aucun diff n'est possible */
  onToggleFile?: ((path: string) => void) | null;
  /** chemins dont le diff est déplié */
  openPaths?: ReadonlySet<string>;
  /** corps du diff d'un fichier, fourni par le propriétaire de l'état */
  renderFileDiff?: (path: string) => ReactNode;
}) {
  if (!files.length) return null;
  const opened = openPaths ?? new Set<string>();
  const anyOpen = files.some((f) => opened.has(f.path));
  return (
    <div className="changed-files-card">
      {/* En-tête : le compte, rien d'autre (Thierry 2026-08-21). « Voir le
          diff » faisait doublon avec le clic par fichier ; « Annuler les
          fichiers » avec l'annulation du tour, portée par la bulle user. */}
      {!headless && <div className="changed-files-head"><ChangedFilesCount count={files.length} /></div>}
      <div className={`changed-files-list${anyOpen ? " is-expanded" : ""}`}>
        {files.map((f) => {
          // Dossier atténué + nom vif : deux `methods_en.tex` de dossiers
          // différents restent distinguables, et c'est le nom qu'on lit.
          const dir = f.path.length > f.name.length ? f.path.slice(0, f.path.length - f.name.length) : "";
          const isOpen = opened.has(f.path);
          const diffable = !!onToggleFile && (canDiff?.(f.path) ?? true);
          const ext = f.name.includes(".") ? (f.name.split(".").pop() ?? "").toLowerCase() : "";
          if (!diffable) {
            // Ligne inerte : ni bouton désactivé (hors parcours clavier, titre
            // inaccessible) ni clic sans réponse — juste l'information.
            return (
              <div className="changed-files-item" key={f.path}>
                <div className="changed-files-row is-static" title={f.path}>
                  <FileTypeIcon ext={ext} />
                  <span className="changed-files-path">
                    {dir && <span className="changed-files-dir">{dir}</span>}
                    <span className="changed-files-name">{f.name}</span>
                  </span>
                  {f.add != null && <span className="diff-add">+{f.add}</span>}
                  {f.del != null && <span className="diff-del">−{f.del}</span>}
                </div>
              </div>
            );
          }
          return (
            <div className="changed-files-item" key={f.path}>
              <RowButton className="changed-files-row" title={f.path} aria-expanded={isOpen}
                onClick={() => onToggleFile!(f.path)}>
                <FileTypeIcon ext={ext} />
                <span className="changed-files-path">
                  {dir && <span className="changed-files-dir">{dir}</span>}
                  <span className="changed-files-name">{f.name}</span>
                </span>
                {f.add != null && <span className="diff-add">+{f.add}</span>}
                {f.del != null && <span className="diff-del">−{f.del}</span>}
                <Tick open={isOpen} />
              </RowButton>
              {isOpen && renderFileDiff && (
                <div className="changed-files-diff">{renderFileDiff(f.path)}</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

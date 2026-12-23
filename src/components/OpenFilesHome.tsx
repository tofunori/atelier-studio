// « Fichiers ouverts » quand rien n'est ouvert : l'état vide de toute l'app,
// puis les fichiers récents dans les rangées de l'accueil du projet.
import { t } from "../lib/i18n";
import { FileGlyph } from "./fileGlyphs";
import { Button, EmptyState, RowButton } from "./ui";
import "../styles/research-home.css";

export function OpenFilesHome({ recentFiles, onOpenFile, onBrowse }: {
  recentFiles: string[];
  onOpenFile: (relative: string) => void;
  /** absent quand l'explorateur est déjà ouvert à côté */
  onBrowse?: () => void;
}) {
  return (
    <div className="open-files">
      <div className="open-files-body">
        <EmptyState
          title={t("ide.empty-title")}
          description={t("ide.empty-sub")}
          actions={onBrowse && <Button onClick={onBrowse}>{t("ide.browse")}</Button>}
        />
        {recentFiles.length > 0 && (
          <section className="rh-section" aria-label={t("ide.recent")}>
            <h2>{t("ide.recent")}</h2>
            <div className="rh-rows">
              {recentFiles.map((relative) => {
                const cut = relative.lastIndexOf("/");
                const name = relative.slice(cut + 1);
                return (
                  <RowButton key={relative} className="rh-row" title={relative} onClick={() => onOpenFile(relative)}>
                    <FileGlyph name={name} />
                    <span className="path">
                      <span className="name">{name}</span>
                      {cut > 0 && <span className="dir">{relative.slice(0, cut)}</span>}
                    </span>
                  </RowButton>
                );
              })}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

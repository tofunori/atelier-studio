// Un fichier se lit partout de la même façon (Git, Historique, Résultats) : son
// nom d'abord, son dossier ensuite et plus éteint ; à droite, ce qui y a changé.
import "./FilePath.css";

/** Nom et dossier d'un chemin. Un dossier non suivi arrive avec sa barre
 * finale (« figures/essais/ ») : elle reste au nom, qui sinon serait vide. */
function splitPath(path: string): { name: string; folder: string } {
  const isFolder = path.endsWith("/");
  const clean = isFolder ? path.slice(0, -1) : path;
  const slash = clean.lastIndexOf("/");
  return {
    name: `${clean.slice(slash + 1)}${isFolder ? "/" : ""}`,
    folder: slash > 0 ? clean.slice(0, slash) : "",
  };
}

export function FilePath({ path }: { path: string }) {
  const { name, folder } = splitPath(path);
  return (
    <span className="file-path" title={path}>
      <span className="file-path-name">{name}</span>
      {folder && <span className="file-path-dir"><bdi>{folder}</bdi></span>}
    </span>
  );
}

/** Lignes ajoutées et retirées. Rien quand le compte est inconnu ou nul. */
export function FileStats({ add, del }: { add?: number | null; del?: number | null }) {
  if (!add && !del) return null;
  return (
    <span className="file-stats">
      {!!add && <em className="plus">+{add}</em>}
      {!!del && <em className="minus">−{del}</em>}
    </span>
  );
}

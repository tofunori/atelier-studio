import { splitPath } from "./gitSurfaceModel";

/** Un fichier se reconnaît à son nom ; son dossier suit, plus éteint. */
export function GitPath({ path }: { path: string }) {
  const { name, folder } = splitPath(path);
  return (
    <span className="git-path" title={path}>
      <span className="git-path-name">{name}</span>
      {folder && <span className="git-path-dir"><bdi>{folder}</bdi></span>}
    </span>
  );
}

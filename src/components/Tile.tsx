// Tuile d'une pièce jointe au message qu'on écrit (Thierry, 2026-12-25) : deux
// lignes, ce qu'on lit d'abord puis d'où ça vient, et une croix au survol.
import { type HTMLAttributes, type ReactNode } from "react";
import { XIcon } from "lucide-react";
import { t } from "../lib/i18n";
import { IconButton } from "./ui";
import { cx } from "./ui/internal";
import "./Tile.css";

/** `name` : ce que la croix dit retirer. */
export function Tile({ name, onRemove, className, children, ...rest }: HTMLAttributes<HTMLDivElement> & {
  name: string;
  onRemove: () => void;
}) {
  const remove = `${t("action.remove")} ${name}`;
  return (
    <div {...rest} className={cx("tile", className)}>
      {children}
      <IconButton size="s" className="tile-remove" label={remove} title={remove} onClick={onRemove}><XIcon aria-hidden="true" /></IconButton>
    </div>
  );
}

export function TileWords({ top, sub }: { top: ReactNode; sub?: ReactNode }) {
  return (
    <span className="tile-words">
      <span className="tile-top">{top}</span>
      {sub && <span className="tile-sub">{sub}</span>}
    </span>
  );
}

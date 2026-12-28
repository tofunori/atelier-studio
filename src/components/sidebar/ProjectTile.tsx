// Tuile d'un projet dans la colonne : son icône, ou son symbole de deux
// lettres (lib/projectSymbol). La même, colonne ouverte ou repliée.
import type { CSSProperties, ReactNode } from "react";
import type { ProjMeta } from "../../lib/projectMeta";
import { ProjIcon } from "./projectIcons";

export function ProjectTile({ meta, symbol, glyph }: { meta?: ProjMeta; symbol?: string; glyph?: ReactNode }) {
  const icon = meta?.label?.startsWith("icon:") ? meta.label.slice(5) : null;
  return (
    <span
      className="side-tile"
      data-tint={meta?.color ? "" : undefined}
      style={meta?.color ? { "--tint": meta.color } as CSSProperties : undefined}
      aria-hidden="true"
    >
      {glyph ?? (icon ? <ProjIcon name={icon} size={12} /> : symbol)}
    </span>
  );
}

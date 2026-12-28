// L'étoile d'un article : pleine, il est dans les favoris.
import { StarIcon } from "../icons";
import { IconButton } from "../ui/IconButton";
import { cx } from "../ui/internal";
import { strings } from "./biblioModel";
import type { BiblioActions } from "./menu";
import type { LibraryItem } from "./types";

export function FavoriteButton({ item, actions, className }: { item: LibraryItem; actions: BiblioActions; className?: string }) {
  const s = strings();
  const label = item.fav ? s.unstar : s.star;
  return (
    <IconButton className={cx("biblio-star", className)} label={label} title={label} aria-pressed={!!item.fav} onClick={() => actions.mark([item], "fav", !item.fav)}>
      <StarIcon />
    </IconButton>
  );
}

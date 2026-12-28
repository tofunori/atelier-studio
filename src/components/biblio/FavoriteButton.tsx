// L'étoile d'un article : pleine, il est dans les favoris.
import { StarIcon } from "../icons";
import { IconButton } from "../ui/IconButton";
import { strings } from "./biblioModel";
import type { BiblioActions } from "./menu";
import type { LibraryItem } from "./types";

export function FavoriteButton({ item, actions }: { item: LibraryItem; actions: BiblioActions }) {
  const s = strings();
  const label = item.fav ? s.unstar : s.star;
  return (
    <IconButton className="biblio-star" label={label} title={label} aria-pressed={!!item.fav} onClick={() => actions.mark([item], "fav", !item.fav)}>
      <StarIcon />
    </IconButton>
  );
}

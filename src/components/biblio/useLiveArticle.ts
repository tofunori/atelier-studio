// L'article dont on parle, dit au chat tant que la surface est là.
import { useEffect } from "react";
import { articleLiveContext, publishSurfaceLiveContext } from "../../lib/liveContext";
import { plainText } from "./Inline";
import type { LibraryItem } from "./types";

export function useLiveArticle(item: LibraryItem | undefined) {
  useEffect(() => {
    publishSurfaceLiveContext("biblio", item ? articleLiveContext({
      key: item.key, title: plainText(item.title), creators: item.authors.join(", "), year: item.year ?? "", doi: item.doi,
    }) : null);
  }, [item]);
  useEffect(() => () => publishSurfaceLiveContext("biblio", null), []);
}

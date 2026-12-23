// Palette de commandes montée par l'App : les rangées (lib/palette) se
// construisent ici, dans le chunk chargé à l'ouverture, et non plus dans
// l'entrée (budget d'entrée, visite guidée 2026-11-19).
import { useCallback, useMemo } from "react";
import CommandPalette from "./CommandPalette";
import { fileSearch } from "../lib/fileSearch";
import { buildItems, fileItem, type PaletteContext } from "../lib/palette";

export default function CommandPaletteFromContext({ context, onClose }: {
  context: PaletteContext;
  onClose: () => void;
}) {
  const items = useMemo(() => buildItems(context), [context]);
  // l'index des fichiers ne se refait que si la liste change
  const index = useMemo(() => fileSearch(context.files), [context.files]);
  const searchFiles = useCallback((query: string, limit: number) =>
    index.files(query, limit, context.recentFiles).map(({ item, score }) => ({ item: fileItem(item, context), score })),
  [context, index]);
  return <CommandPalette open items={items} searchFiles={searchFiles} onClose={onClose} />;
}

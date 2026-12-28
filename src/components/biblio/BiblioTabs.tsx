// Les onglets : la bibliothèque, puis chaque article ouvert.
import type { Dispatch } from "react";
import { FileTextIcon, LibraryIcon } from "lucide-react";
import { TabStrip, type SurfaceTab } from "../ui/SurfaceTabs";
import { strings } from "./biblioModel";
import { plainText } from "./Inline";
import type { BiblioTab, BiblioTabsAction } from "./useBiblioTabs";

const LIBRARY = "library";

export function BiblioTabs({ tabs, active, dispatch }: {
  tabs: readonly BiblioTab[];
  active: string | null;
  dispatch: Dispatch<BiblioTabsAction>;
}) {
  const s = strings();
  const strip: SurfaceTab[] = [
    { id: LIBRARY, label: s.title, icon: <LibraryIcon />, tabId: "biblio-library-tab", panelId: "biblio-library-panel" },
    ...tabs.map(({ key, item }): SurfaceTab => {
      const label = plainText(item.title);
      return {
        id: key, label, icon: <FileTextIcon />, tabId: `biblio-tab-${key}`, panelId: `biblio-panel-${key}`,
        close: { label: s.closeTab(label), onClose: () => dispatch({ type: "close", key }) },
      };
    }),
  ];
  return (
    <TabStrip label={s.tabs} tabs={strip} active={active ?? LIBRARY} onActivate={(id) => dispatch({ type: "activate", key: id === LIBRARY ? null : id })} />
  );
}

import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  BookTextIcon, Columns2Icon, CompassIcon, HistoryIcon, Maximize2Icon, MessageSquarePlusIcon, PaletteIcon,
  PanelRightIcon, SettingsIcon, TypeIcon,
} from "lucide-react";
import { best, type Scored } from "../lib/fileSearch";
import { searchItems, type PaletteItem, type PaletteSection } from "../lib/palette";
import { shortcutLabel } from "../lib/shortcutLabel";
import { t } from "../lib/i18n";
import { FileGlyph } from "./fileGlyphs";
import { ProviderIcon } from "./icons";
import { AllProjectsGlyph } from "./sidebar/AllProjectsGlyph";
import { SURFACES } from "./surfaces";
import { Dialog, DialogContent, DialogTitle } from "./shadcn/dialog";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "./shadcn/command";
import { Kbd, KbdGroup } from "./shadcn/kbd";

const SECTION_ORDER: PaletteSection[] = ["recents", "actions", "layout", "surfaces", "fichiers", "chats", "references"];
const LIMIT = 12;

const COMMAND_ICONS: Record<string, ReactNode> = {
  "action:new-chat": <MessageSquarePlusIcon />,
  "action:resume": <HistoryIcon />,
  "action:all-projects": <AllProjectsGlyph />,
  "action:settings": <SettingsIcon />,
  "action:next-theme": <PaletteIcon />,
  "action:retitle": <TypeIcon />,
  "action:guided-tour": <CompassIcon />,
  // les mêmes dessins que les deux boutons du coin, pour les mêmes gestes
  "layout:chat": <PanelRightIcon />,
  "layout:split": <Columns2Icon />,
  "layout:atelier": <Maximize2Icon />,
};

/** L'icône dit de quoi il s'agit : le type du fichier, le fournisseur de la
 *  conversation, ou l'icône que la commande porte déjà ailleurs dans l'app. */
function itemIcon(item: PaletteItem): ReactNode {
  if (item.section === "fichiers" || item.section === "recents") return <FileGlyph name={item.label} />;
  if (item.section === "chats") return <ProviderIcon provider={item.provider ?? ""} size={14} />;
  if (item.section === "references") return <BookTextIcon />;
  if (item.section === "surfaces") return SURFACES.find((surface) => item.id === `surface:${surface.id}`)?.icon;
  return COMMAND_ICONS[item.id];
}

function sectionLabel(section: PaletteSection): string {
  return t(`palette.section.${section}` as any);
}

type Group = { section: PaletteSection; items: PaletteItem[] };

const groupsOf = (items: PaletteItem[], order: PaletteSection[]): Group[] =>
  order.map((section) => ({ section, items: items.filter((item) => item.section === section) }))
    .filter((group) => group.items.length > 0);

export default function CommandPalette({
  open,
  items,
  searchFiles,
  onClose,
}: {
  open: boolean;
  items: PaletteItem[];
  /** Les fichiers du projet, cherchés à part : ils se comptent en milliers. */
  searchFiles?: (query: string, limit: number) => Scored<PaletteItem>[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  // la frappe passe d'abord, les résultats suivent
  const searched = useDeferredValue(query);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    window.setTimeout(() => inputRef.current?.focus(), 0);
  }, [open]);

  const groups = useMemo(() => {
    const q = searched.trim();
    if (!q) return groupsOf(items.filter((item) => item.start), SECTION_ORDER);
    const found = best([...searchItems(q, items), ...(searchFiles?.(q, LIMIT) ?? [])], LIMIT);
    // la section qui porte le meilleur résultat passe en tête
    const order = [...new Set(found.map(({ item }) => item.section))];
    return groupsOf(found.map(({ item }) => item), order);
  }, [items, searchFiles, searched]);

  function run(item: PaletteItem) {
    item.run();
    onClose();
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        className="cmdk-panel"
        overlayClassName="cmdk-dialog-overlay"
        showCloseButton={false}
        aria-label={t("palette.title")}
      >
        <DialogTitle className="tw:sr-only">{t("palette.title")}</DialogTitle>
        <Command className="cmdk-root" shouldFilter={false} label={t("palette.placeholder")}>
          <CommandInput
            ref={inputRef}
            className="cmdk-input"
            value={query}
            onValueChange={setQuery}
            placeholder={t("palette.placeholder")}
            aria-label={t("palette.placeholder")}
          />
          <CommandList id="cmdk-listbox" className="cmdk-list" aria-label={t("palette.results")}>
          <CommandEmpty className="cmdk-empty">{t("palette.empty")}</CommandEmpty>
          {groups.map((group) => (
              <CommandGroup className="cmdk-group" key={group.section} heading={sectionLabel(group.section)}>
                {group.items.map((item) => (
                    <CommandItem
                      key={item.id}
                      value={item.id}
                      className="cmdk-item"
                      onSelect={() => run(item)}
                    >
                      <span className="cmdk-icon" aria-hidden="true">{itemIcon(item)}</span>
                      <span className="cmdk-label">{item.label}</span>
                      {item.hint && <span className="cmdk-hint">{item.hint}</span>}
                      {item.shortcut && <span className="cmdk-shortcut">{shortcutLabel(item.shortcut)}</span>}
                    </CommandItem>
                ))}
              </CommandGroup>
          ))}
          </CommandList>
        <div className="cmdk-footer">
          <KbdGroup aria-label={t("palette.navigate")}><Kbd>↑</Kbd><Kbd>↓</Kbd></KbdGroup>
          <span>{t("palette.navigate")}</span>
          <Kbd>↵</Kbd><span>{t("palette.open")}</span>
          <Kbd>esc</Kbd><span>{t("palette.close")}</span>
        </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

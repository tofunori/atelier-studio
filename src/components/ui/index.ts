// Barrel public du design system Atelier. Pas de Card/Stack/Box/Text génériques :
// chaque export porte un rôle ou un pattern produit stable. Styles associés :
// src/styles/primitives.css ; valeurs : src/styles/tokens.css.
export { Button, type ButtonProps, type ButtonVariant } from "./Button";
export { IconButton } from "./IconButton";
export { CloseButton, CloseIcon } from "./CloseButton";
export { CopyButton, CopyTextButton } from "./CopyButton";
export { copyText, useCopy } from "./useCopy";
export { SearchField } from "./SearchField";
export { Spinner } from "./Spinner";
export { RowButton } from "./RowButton";
export { Tooltip, TooltipProvider, TOOLTIP_DELAY_MS } from "./Tooltip";
// Menu ancré : LazyDropdownMenu (import par chemin) → DropdownMenuSurface.
// PAS de re-export statique ici : il tirerait le chunk Base UI dans le bundle
// principal et annulerait le lazy-loading.
export {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverDescription,
} from "./Popover";
export { SegmentedControl, type SegmentedOption } from "./SegmentedControl";
export { Select, type SelectOption, type SelectOptionGroup } from "../Select";
export { SurfaceHeader } from "./SurfaceHeader";
export { EmptyState } from "./EmptyState";
export { InlineNotice, type NoticeTone } from "./InlineNotice";
export { StatusBadge, type BadgeStatus, type StatusBadgeProps } from "./StatusBadge";
export { InspectorPanel } from "./InspectorPanel";
export { ContextChip } from "./ContextChip";
export {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "./Tabs";
export { ActivityDisclosure } from "./ActivityDisclosure";
export { AppOverlays } from "./AppOverlays";
export { showSuccess, showError, showInfo, showUndo } from "./toast";
export { ScrollToBottomButton } from "./ScrollToBottomButton";

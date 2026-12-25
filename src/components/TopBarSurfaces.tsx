// Surfaces dans la barre du haut (plan 055 ; refonte « onglets posés »,
// variante B + S2 du 2026-11-09). La moitié atelier suit la même phrase que
// celle du chat : des onglets à gauche, UN ⌄ au bord.
//  - La Galerie est un onglet épinglé, icône seule, toujours en tête.
//  - Les surfaces qu'on épingle la suivent, en icônes seules elles aussi
//    (2026-12-25) : l'épingle au bout de leur rangée du ⌄, ou leur clic droit.
//  - La surface ouverte ailleurs (terminal, navigateur, bibliothèque…) devient
//    un onglet à sa suite ; plus de pastille « IDE » : un document ouvert est
//    lui-même un onglet (TopBarTabs).
//  - Le ⌄ au bord ouvre toutes les autres surfaces et les outils.
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { t } from "../lib/i18n";
import { toggleSurfacePin, useSurfacePins } from "../lib/surfacePins";
import { dispatchWorkspacePointerDragStart, shouldSuppressWorkspaceSourceClick } from "../lib/workspaceDrag";
import { SURFACES, type Surface } from "./surfaces";
import { requestWorkspacePaneMenu } from "../lib/workspacePaneMenu";
import { IconButton } from "./ui/IconButton";
import { RowButton } from "./ui/RowButton";
import { LazyDropdownMenu } from "./ui/LazyDropdownMenu";

import { ChevronDownIcon, CodeXmlIcon, FolderIcon, LayoutListIcon, PinIcon } from "lucide-react";
/** Cible de la barre : une surface de l'atelier, l'IDE, ou l'explorateur. */
export type TargetId = Surface | "ide" | "explorer" | "annots";

/** Le glisser-déposer d'une surface vers un pane, identique à celui du rail. */
function dragProps(surface: Surface) {
  return {
    onClickCapture: (event: React.MouseEvent<HTMLElement>) => {
      if (!shouldSuppressWorkspaceSourceClick({ kind: "surface", surface })) return;
      event.preventDefault();
      event.stopPropagation();
    },
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      dispatchWorkspacePointerDragStart(event.nativeEvent, { kind: "surface", surface });
    },
  };
}

const EXPLORER_ICON = (
  <FolderIcon size={14} />
);
const ANNOTS_ICON = (
  <LayoutListIcon size={14} />
);
const IDE_ICON = (
  <CodeXmlIcon size={14} />
);

export type TopBarTarget = {
  id: TargetId;
  label: string;
  icon: React.ReactNode;
  active: boolean;
  onSelect: () => void;
  /** seules les vraies surfaces se déposent dans un pane */
  surface: Surface | null;
};

export type SurfaceProps = {
  activeSurface: Surface;
  showAtelier: boolean;
  ideActive: boolean;
  showExplorer: boolean;
  onSelectSurface: (surface: Surface) => void;
  onSelectIde: () => void;
  onToggleExplorer: () => void;
  onToggleAnnots: () => void;
};

export function buildTargets(p: SurfaceProps): TopBarTarget[] {
  return [
    {
      id: "explorer",
      label: t("atelier.file-explorer"),
      icon: EXPLORER_ICON,
      active: p.showExplorer,
      onSelect: p.onToggleExplorer,
      surface: null,
    },
    {
      id: "ide",
      label: t("atelier.ide"),
      icon: IDE_ICON,
      active: p.ideActive,
      onSelect: p.onSelectIde,
      surface: null,
    },
    {
      id: "annots",
      label: t("atelier.annotations"),
      icon: ANNOTS_ICON,
      active: false,   // l'état vit dans le lecteur PDF
      onSelect: p.onToggleAnnots,
      surface: null,
    },
    ...SURFACES.map((s) => ({
      id: s.id as TargetId,
      label: t(s.labelKey),
      icon: s.icon,
      // l'IDE occupe la même case que la galerie : une surface n'est active
      // que si l'atelier est visible ET que l'IDE ne la recouvre pas
      active: p.showAtelier && p.activeSurface === s.id && !(s.id === "atelier" && p.ideActive),
      onSelect: () => p.onSelectSurface(s.id),
      surface: s.id,
    })),
  ];
}

/** Les outils (bascules et IDE) suivent les surfaces dans le menu. */
const TOOL_IDS: TargetId[] = ["explorer", "ide", "annots"];

/** Surface ouverte hors galerie : c'est elle qui devient un onglet. L'IDE ne
 *  se nomme que s'il n'a aucun document actif (sinon l'onglet du document
 *  suffit). */
function currentSurface(p: SurfaceProps, documentActive: boolean): TopBarTarget | undefined {
  const targets = buildTargets(p);
  return targets.find((target) => target.active && target.surface && target.id !== "atelier")
    ?? (p.showAtelier && p.ideActive && !documentActive ? targets.find((target) => target.id === "ide") : undefined);
}

/** Pas d'une épingle à l'autre, et ce que le reste de la bande garde quoi qu'il
 *  arrive : la Galerie, un document lisible et le compteur « +N ». */
const PIN_STEP = 34;
const KEPT = 216;

/** Combien d'épingles tiennent. Panneau resserré, elles se rendent une à une
 *  avant de couper un document ; le ⌄ les garde toutes. */
function usePinRoom(strip: RefObject<HTMLElement | null>): number {
  const [room, setRoom] = useState(Infinity);
  const measure = () => {
    const host = strip.current?.closest(".topbar-right")?.getBoundingClientRect();
    const menu = strip.current?.closest(".topbar-right")?.querySelector(".topbar-surfaces-menu")?.getBoundingClientRect();
    if (!host?.width || !menu) return;
    const named = strip.current?.querySelector(".topbar-surface-tab")?.getBoundingClientRect().width ?? 0;
    setRoom(Math.max(0, Math.floor((menu.left - host.left - named - KEPT) / PIN_STEP)));
  };
  // à chaque rendu : la surface nommée et les contrôles du bord vont et viennent
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const host = strip.current?.closest(".topbar-right");
    if (!host) return;
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return room;
}

/** Une surface épinglée : l'icône seule, comme la Galerie. Ouverte, elle est
 *  l'onglet posé sur le panneau. L'explorateur est une bascule, pas une page :
 *  ouvert, il garde un fond, sans prendre la place de l'onglet. */
function PinnedTarget({ target, posed, onMenu }: {
  target: TopBarTarget; posed: boolean; onMenu: (event: React.MouseEvent<HTMLElement>) => void;
}) {
  const { surface } = target;
  return <span className={`topbar-pinned-tab document-tab-shell${surface ? " topbar-surface-drag" : ""}`}
    data-active={posed} data-pinned="" {...(surface ? dragProps(surface) : {})} onContextMenu={onMenu}>
    <RowButton className="topbar-gallery-main" aria-label={target.label} title={target.label}
      aria-pressed={posed || (target.id === "explorer" && target.active)} onClick={target.onSelect}>
      <span className="topbar-pinned-icon">{target.icon}</span>
    </RowButton>
  </span>;
}

/** Tête de la bande de l'atelier : l'onglet Galerie, les surfaces épinglées,
 *  puis la surface ouverte si elle n'est pas de celles-là. */
export default function TopBarSurfaces(p: SurfaceProps & { documentActive?: boolean }) {
  const targets = buildTargets(p);
  const pins = useSurfacePins().flatMap((id) => targets.find((target) => target.id === id && id !== "atelier") ?? []);
  const [menu, setMenu] = useState<{ id: TargetId; x: number; y: number } | null>(null);
  const gallery = targets.find((target) => target.id === "atelier")!;
  const galleryLabel = t("atelier.gallery-title");
  const open = currentSurface(p, p.documentActive ?? false);
  const posed = pins.find((pin) => pin.id === open?.id);
  const current = posed ? undefined : open;
  const strip = useRef<HTMLSpanElement>(null);
  const room = usePinRoom(strip);
  // l'ouverte reste toujours là, à la dernière place visible
  const head = pins.slice(0, room);
  const visible = posed && !head.includes(posed) ? [...head.slice(0, -1), posed] : head;
  return <span ref={strip} className="topbar-surfaces" role="group" aria-label={t("topbar.surfaces")}>
    <span data-tour="gallery-button" className="topbar-gallery-tab document-tab-shell topbar-surface-drag" data-active={gallery.active} data-pinned=""
      {...dragProps("atelier")}
      onContextMenu={gallery.active ? (event) => requestWorkspacePaneMenu(event, { surface: "atelier" }) : undefined}>
      <RowButton className="topbar-gallery-main" aria-label={galleryLabel} title={galleryLabel}
        aria-pressed={gallery.active} onClick={gallery.onSelect}>
        {gallery.icon}
      </RowButton>
    </span>
    {visible.map((pin) => <PinnedTarget key={pin.id} target={pin} posed={pin === posed}
      // affichée, elle ouvre les actions de son pane, où elle se retire aussi
      onMenu={(event) => {
        if (pin === posed && pin.surface && pin.surface !== "browser") { requestWorkspacePaneMenu(event, { surface: pin.surface }); return; }
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        setMenu({ id: pin.id, x: event.clientX || rect.left, y: event.clientY || rect.bottom });
      }} />)}
    {current && <span className={`topbar-surface-tab document-tab-shell${current.surface ? " topbar-surface-drag" : ""}`} data-active="true"
      {...(current.surface ? dragProps(current.surface) : {})}
      // clic droit = actions du pane de cette surface ; le navigateur garde
      // son menu dans sa propre barre
      onContextMenu={current.surface && current.surface !== "browser"
        ? (event) => requestWorkspacePaneMenu(event, { surface: current.surface! })
        : undefined}>
      <RowButton className="topbar-surface-main" aria-current="page" title={current.label} onClick={current.onSelect}>
        <span className="topbar-surface-icon">{current.icon}</span>
        <span className="topbar-surface-name">{current.label}</span>
      </RowButton>
    </span>}
    {/* hors de la barre, qui rogne : même ancre invisible que le menu du pane */}
    {menu && createPortal(<span className="workspace-pane-controls" data-pane-controls="anchor">
      <LazyDropdownMenu open onOpenChange={(next) => { if (!next) setMenu(null); }} align="start" sideOffset={2}
        header={targets.find((target) => target.id === menu.id)!.label}
        trigger={<IconButton className="workspace-pane-menu-anchor" label={t("topbar.surfaces")} size="s" tabIndex={-1}
          style={{ left: menu.x, top: menu.y }}><span /></IconButton>}
        items={[{ key: "unpin", label: t("topbar.unpin-surface"), onSelect: () => toggleSurfacePin(menu.id) }]} />
    </span>, document.body)}
  </span>;
}

/** L'épingle au bout d'une rangée du ⌄ : elle n'ouvre rien et laisse le menu
 *  ouvert, on en pose plusieurs de suite. Au clavier et au lecteur d'écran, le
 *  même geste est dans le menu de la surface ouverte (AtelierPane). */
function PinToggle({ id, pinned }: { id: TargetId; pinned: boolean }) {
  // la rangée choisit au relâchement comme au clic : ni l'un ni l'autre ne passe
  const hold = (event: React.SyntheticEvent) => { event.preventDefault(); event.stopPropagation(); };
  return <RowButton className="topbar-menu-pin" aria-hidden="true" tabIndex={-1} data-pinned={pinned ? "" : undefined}
    title={t(pinned ? "topbar.unpin-surface" : "topbar.pin-surface")}
    onPointerDown={hold} onMouseDown={hold} onPointerUp={hold} onMouseUp={hold}
    onClick={(event) => { hold(event); toggleSurfacePin(id); }}>
    <PinIcon size={14} fill={pinned ? "currentColor" : "none"} />
  </RowButton>;
}

/** Le ⌄ au bord de l'atelier : toutes les surfaces (hors Galerie, qui a son
 *  onglet), puis les outils. */
export function SurfacesMenu(p: SurfaceProps) {
  const [open, setOpen] = useState(false);
  const pins = useSurfacePins();
  const targets = buildTargets(p);
  const item = (target: TopBarTarget) => ({
    key: target.id,
    label: <><span className="topbar-menu-icon">{target.icon}</span>{target.label}<PinToggle id={target.id} pinned={pins.includes(target.id)} /></>,
    checked: target.active, keepOpen: false,
    onSelect: target.onSelect,
  });
  const rest = targets.filter((target) => target.id !== "atelier");
  return <LazyDropdownMenu open={open} onOpenChange={setOpen} align="end" label={t("topbar.surfaces")} className="topbar-surfaces-list"
    trigger={<IconButton data-tour="surfaces" className="topbar-surfaces-menu" label={t("topbar.surfaces")} aria-haspopup="menu" aria-expanded={open}>
      <ChevronDownIcon size={12} />
    </IconButton>}
    groups={[
      { key: "surfaces", label: t("topbar.open-in-atelier"), items: rest.filter((target) => !TOOL_IDS.includes(target.id)).map(item) },
      { key: "tools", separatorBefore: true, items: rest.filter((target) => TOOL_IDS.includes(target.id)).map(item) },
    ]} />;
}

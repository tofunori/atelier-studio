import { useLayoutEffect, useRef, useState } from "react";
import { ProjectChatTabs, type ProjectChatTab, type ChatTabActions, type ChatTabControls } from "./chat/ProjectChatTabs";
import { ChatHeaderSlot } from "./ChatHeaderSlot";
import { syncTabEdges, useToolbarDividerAlignment } from "./useToolbarDividerAlignment";
import "../styles/local-headers.css";
import { t } from "../lib/i18n";
import { shortcutLabel } from "../lib/shortcutLabel";
import type { QuickAskSign } from "../lib/quickAskTurn";
import { IconButton, Spinner } from "./ui";
import { LazyDropdownMenu } from "./ui/LazyDropdownMenu";
import TopBarSurfaces, { SurfacesMenu, buildTargets } from "./TopBarSurfaces";
import TopBarTabs, { isDocumentTab, type PaneTab } from "./TopBarTabs";
import { WorkspacePaneMenuSlot } from "./WorkspacePaneMenuSlot";
import type { Surface } from "./surfaces";
import { CollapseIcon, ExpandIcon, MoreIcon, PanelIcon, ZapIcon } from "./icons";
import { MinusIcon, PanelLeftIcon, SearchIcon, SquareIcon, XIcon } from "lucide-react";

function isNonMacTauriWindow(): boolean {
  return typeof window !== "undefined"
    && "__TAURI_INTERNALS__" in window
    && typeof navigator !== "undefined"
    && !/Mac/i.test(navigator.platform);
}

function LinuxWindowControls() {
  if (!isNonMacTauriWindow()) return null;
  const withWin = (fn: (win: Awaited<ReturnType<typeof import("@tauri-apps/api/window")["getCurrentWindow"]>>) => Promise<void>) => {
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => fn(getCurrentWindow()))
      .catch(() => {});
  };
  return (
    <div className="topbar-linux-win-controls">
      <IconButton
        size="s"
        label={t("action.window-minimize")}
        onClick={() => withWin((w) => w.minimize())}
      >
        <MinusIcon size={14} />
      </IconButton>
      <IconButton
        size="s"
        label={t("action.window-maximize")}
        onClick={() => withWin((w) => w.toggleMaximize())}
      >
        <SquareIcon size={12} />
      </IconButton>
      <IconButton
        size="s"
        className="topbar-linux-win-close"
        label={t("action.close")}
        onClick={() => withWin((w) => w.close())}
      >
        <XIcon size={14} />
      </IconButton>
    </div>
  );
}

type Layout = "chat" | "split" | "atelier";

/**
 * Le panneau de droite en deux boutons (demande de Thierry, 2026-12-23) :
 * l'un l'agrandit puis le remet à côté du chat, l'autre le masque puis le
 * remontre. Les deux restent là dans les trois dispositions : rien ne bouge
 * dans la barre, et chaque disposition est à un clic des deux autres.
 */
function panelActions(layout: Layout, onSetLayout: (layout: Layout) => void) {
  const full = layout === "atelier";
  const hidden = layout === "chat";
  return {
    size: {
      label: t(full ? "layout.panel-restore" : "layout.panel-expand"),
      shortcut: shortcutLabel(full ? "mod+0" : "mod+2"),
      onSelect: () => onSetLayout(full ? "split" : "atelier"),
    },
    show: {
      label: t(hidden ? "layout.panel-show" : "layout.panel-hide"),
      shortcut: shortcutLabel(hidden ? "mod+0" : "mod+1"),
      onSelect: () => onSetLayout(hidden ? "split" : "chat"),
    },
  };
}

/**
 * Barre du haut « onglets posés » (variante B + S2, choisie par Thierry le
 * 2026-11-09). Deux moitiés, chacune calée sur le panneau qu'elle pilote et
 * suivant la même phrase : des onglets à gauche, un seul ⌄ au bord.
 *  - moitié chat : onglets des chats, puis (au bord du panneau du chat) les
 *    sous-agents et le ⌄ « Nouveau chat + tous les chats » ;
 *  - moitié atelier : onglet Galerie épinglé, surface ouverte, documents, puis
 *    le ⌄ des surfaces et la disposition.
 * L'onglet actif prend le fond de son panneau et s'y fond (CSS) : on lit d'un
 * coup d'œil quel onglet pilote quel panneau. Languette d'un seul tenant
 * (2026-11-09) : sans couture, raccordé par des pieds arrondis, coin du
 * panneau carré quand l'onglet en part (syncTabEdges).
 */
export default function TopBar({
  home = false,
  sideOpen,
  onToggleSide,
  dividerVisible,
  chatTabControls,
  chatTabActions,
  chats = [],
  activeChatId = null,
  unreadChatIds,
  chatTitle,
  onSelectChat,
  onNewChat,
  activeProject,
  layout,
  onSetLayout,
  onOpenPalette,
  onQuickAsk,
  quickAsk = null,
  activeSurface,
  showAtelier,
  showExplorer,
  onToggleExplorer,
  onToggleAnnots,
  onSelectSurface,
  onSelectIde,
  ideActive,
  tabs,
  activeTab,
  onSelectTab,
  onCloseTab,
}: {
  /** L'accueil des projets couvre l'app : la barre se tait (elle agirait sur
   *  ce qu'on ne voit pas) et ne garde que la fenêtre. */
  home?: boolean;
  /** colonne de gauche ouverte, ou repliée en icônes */
  sideOpen: boolean;
  onToggleSide: () => void;
  dividerVisible?: boolean;
  chatTabControls?: ChatTabControls;
  chatTabActions?: ChatTabActions;
  chats?: ProjectChatTab[];
  activeChatId?: string | null;
  unreadChatIds?: ReadonlySet<string>;
  chatTitle?: string;
  onSelectChat?: (id: string) => void;
  onNewChat?: () => void;
  activeProject: string | null;
  layout: Layout;
  onSetLayout: (layout: Layout) => void;
  onOpenPalette: () => void;
  onQuickAsk: () => void;
  /** Une question rapide attend, repliée : sans signe, on l'oublierait. */
  quickAsk?: QuickAskSign | null;
  activeSurface: Surface;
  showAtelier: boolean;
  showExplorer: boolean;
  onToggleExplorer: () => void;
  onToggleAnnots: () => void;
  onSelectSurface: (surface: Surface) => void;
  onSelectIde: () => void;
  ideActive: boolean;
  /** Onglets du pane focalisé (lot 068) — ils vivaient dans le rail, où
   *  48 px les réduisaient à deux lettres. Vide = section absente. */
  tabs: PaneTab[];
  activeTab: string | null;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const split = dividerVisible ?? (layout === "split" && showAtelier);
  useToolbarDividerAlignment(barRef, split, layout);
  // l'onglet actif change sans redimensionnement : recaler le raccord à chaque rendu
  useLayoutEffect(() => { syncTabEdges(barRef.current); });
  const [windowMenu, setWindowMenu] = useState(false);
  const surfaces = { activeSurface, showAtelier, ideActive, showExplorer, onSelectSurface, onSelectIde, onToggleExplorer, onToggleAnnots };
  const documentActive = showAtelier && tabs.some((tab) => tab.id === activeTab && isDocumentTab(tab));
  const chatVisible = layout !== "atelier";
  const panel = panelActions(layout, onSetLayout);
  // Tout ce que l'atelier ouvre commence par une barre (--surface-header) :
  // l'onglet actif en prend le ton pour s'y fondre (Graphite, 2026-11-15).
  // Seuls l'accueil de l'éditeur et les Preuves, des pages sans barre, gardent
  // le fond du panneau.
  const atelierTopBar = showAtelier && (documentActive || (!ideActive && activeSurface !== "preuves"));
  const handleTopBarMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !isNonMacTauriWindow()) return;
    const target = e.target as HTMLElement | null;
    if (!target || target.closest("button, a, input, select, textarea, [role='tab'], [role='menuitem']")) return;
    if (!target.hasAttribute("data-tauri-drag-region")) return;
    if (e.detail === 2) {
      void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().toggleMaximize()).catch(() => {});
      return;
    }
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().startDragging()).catch(() => {});
  };
  return (
    <div ref={barRef} className="topbar" data-tauri-drag-region data-home={home ? "" : undefined} data-layout={split ? "split" : layout}
      onMouseDown={handleTopBarMouseDown}
      data-chat-attached={chatVisible ? "" : undefined} data-atelier-attached={showAtelier && layout !== "chat" ? "" : undefined}
      data-atelier-top={atelierTopBar ? "bar" : undefined}>
      {/* à côté des boutons de la fenêtre, au même endroit que la colonne soit
          ouverte ou repliée */}
      <div className="topbar-lead">
        <IconButton label={t(sideOpen ? "sidebar.hide" : "sidebar.show")}
          title={`${t(sideOpen ? "sidebar.hide" : "sidebar.show")} (${shortcutLabel("mod+\\")})`} onClick={onToggleSide}>
          <PanelLeftIcon size={16} />
        </IconButton>
        <IconButton label={t("topbar.search")} title={`${t("topbar.search")} (${shortcutLabel("mod+K")})`} onClick={onOpenPalette}>
          <SearchIcon size={16} />
        </IconButton>
      </div>
      <div className="topbar-start" data-tauri-drag-region>
      {onSelectChat && onNewChat && (chats.length > 0 || activeProject) ? (
        <ProjectChatTabs unread={unreadChatIds} controls={chatTabControls} actions={chatTabActions} chats={chats} activeId={activeChatId}
          onSelect={onSelectChat} onNew={onNewChat} beforeMenu={<ChatHeaderSlot />} />
      ) : <>{chatTitle ? <span className="topbar-chat-title">{chatTitle}</span> : null}<span className="flex" data-tauri-drag-region /><ChatHeaderSlot /></>}
      </div>
      <div className="topbar-right" data-tauri-drag-region>
        <span className="topbar-atelier-tabs" data-tauri-drag-region>
          <TopBarSurfaces {...surfaces} documentActive={documentActive} />
          <TopBarTabs allTabsMenu tabs={tabs} activeTab={showAtelier ? activeTab : null} onSelectTab={onSelectTab} onCloseTab={onCloseTab} />
        </span>
        <WorkspacePaneMenuSlot />
        <span className="flex" data-tauri-drag-region />
        {quickAsk && (
          <IconButton
            className="topbar-qa"
            label={quickAsk === "answered" ? `${t("qa.open")} · ${t("qa.answered")}` : t("qa.open")}
            title={`${t(quickAsk === "answered" ? "qa.answered" : "qa.open")} (${shortcutLabel("mod+alt+K")})`}
            onClick={onQuickAsk}
          >
            {quickAsk === "busy" ? <Spinner size={14} aria-hidden="true" /> : <ZapIcon />}
            {quickAsk === "answered" && <span className="topbar-qa-dot" aria-hidden="true" />}
          </IconButton>
        )}
        <SurfacesMenu {...surfaces} />
        <span className="topbar-div" />
        <div className="topbar-layout-controls" data-tour="layout">
          <IconButton size="s" className={layout === "atelier" ? "is-on" : undefined} label={panel.size.label}
            title={`${panel.size.label} (${panel.size.shortcut})`} onClick={panel.size.onSelect}>
            {layout === "atelier" ? <CollapseIcon /> : <ExpandIcon />}
          </IconButton>
          <IconButton size="s" label={panel.show.label}
            title={`${panel.show.label} (${panel.show.shortcut})`} onClick={panel.show.onSelect}>
            <PanelIcon />
          </IconButton>
        </div>
        <div className="topbar-window-overflow">
          <LazyDropdownMenu open={windowMenu} onOpenChange={setWindowMenu} align="end"
            label={t("action.more")}
            trigger={<IconButton label={t("action.more")} aria-haspopup="menu" aria-expanded={windowMenu}><MoreIcon /></IconButton>}
            items={[
              {key:"surfaces", label:t("topbar.surfaces"), children:buildTargets(surfaces).map(target => ({key:target.id,label:target.label,onSelect:target.onSelect}))},
              {key:"search", label:t("topbar.search"), onSelect:onOpenPalette},
              {key:"panel-size", label:panel.size.label, onSelect:panel.size.onSelect},
              {key:"panel-show", label:panel.show.label, onSelect:panel.show.onSelect},
              {key:"quick", label:t("qa.open"), onSelect:onQuickAsk},
            ]} />
        </div>
        <LinuxWindowControls />
      </div>
    </div>
  );
}

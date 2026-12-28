// Couleur et icône d'un projet : ce que montre sa tuile dans la colonne.
import { useRef } from "react";
import { t } from "../../lib/i18n";
import type { ProjMeta } from "../../lib/projectMeta";
import { projectName } from "../../lib/projectsHome";
import { PROJ_COLORS, PROJ_ICONS, ProjIcon } from "./projectIcons";
import { Input } from "../shadcn/input";
import { Popover, PopoverTitle } from "../shadcn/popover";
import { MenuPanelContent } from "../ui/MenuPanel";
import { IconButton, RowButton } from "../ui";
import { NoneIcon } from "../icons";

// libellé accessible d'une icône : PROJ_ICONS n'a pas de traduction dédiée
// (24 icônes purement décoratives) — un nom lisible dérivé de la clé vaut
// mieux qu'un bouton muet pour le lecteur d'écran.
function iconLabel(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function ProjectStyleMenu(props: {
  /** racine du projet ciblé — transmise telle quelle à onSetMeta */
  root: string;
  meta: ProjMeta | undefined;
  onSetMeta: (root: string, meta: ProjMeta) => void;
  /** ferme le popover — appelé après le choix d'une icône ou la validation de la lettre */
  onClose: () => void;
  /** bouton qui a ouvert le panneau */
  anchor: HTMLElement;
}) {
  const { root, meta, onSetMeta, onClose, anchor } = props;
  const firstRef = useRef<HTMLButtonElement>(null);
  const colorNames = t("project.menu-colors").split(",");
  return (
    <Popover open onOpenChange={(next) => { if (!next) onClose(); }}>
    <MenuPanelContent
      side="bottom"
      align="start"
      sideOffset={4}
      className="project-context-panel"
      anchor={anchor}
      finalFocus={() => anchor}
      initialFocus={firstRef}
    >
      <div className="project-context-heading">
        <span className="project-context-avatar" style={{ color: meta?.color }} aria-hidden="true">
          {meta?.label?.startsWith("icon:") ? <ProjIcon name={meta.label.slice(5)} size={18} /> : meta?.label || <ProjIcon name="folder" size={18} />}
        </span>
        <div className="project-context-identity">
          <PopoverTitle className="project-context-name">{projectName(root, meta)}</PopoverTitle>
          <span className="project-context-path" title={root}>{root}</span>
        </div>
      </div>
      <div className="project-context-appearance">
        <div className="project-context-label">{t("project.menu-color")}</div>
      <div className="swatches">
        {PROJ_COLORS.map((c, index) => (
          <RowButton
            key={c}
            ref={index === 0 ? firstRef : undefined}
            className="swatch"
            style={{ background: c }}
            aria-label={colorNames[index]}
            aria-pressed={meta?.color === c}
            onClick={() => onSetMeta(root, { ...meta, color: c })}
          />
        ))}
        <RowButton
          className="swatch none"
          aria-label={t("sidebar.without-color")}
          aria-pressed={!meta?.color}
          onClick={() => onSetMeta(root, { ...meta, color: undefined })}
        >
          <NoneIcon size={14} />
        </RowButton>
      </div>
      <div className="project-context-label">{t("project.menu-icon")}</div>
      <div className="emoji-grid">
        {Object.keys(PROJ_ICONS).map((name) => {
          const active = meta?.label === "icon:" + name;
          return (
            <IconButton
              key={name}
              className={`emoji-cell ${active ? "on" : ""}`}
              aria-pressed={active}
              label={iconLabel(name)}
              onClick={() => {
                onSetMeta(root, { ...meta, label: "icon:" + name });
                onClose();
              }}
            >
              <ProjIcon name={name} size={14} />
            </IconButton>
          );
        })}
        <RowButton
          className="emoji-cell none"
          aria-label={t("project.menu-reset-icon")}
          onClick={() => {
            onSetMeta(root, { ...meta, label: undefined });
            onClose();
          }}
        >
          <NoneIcon size={14} />
        </RowButton>
      </div>
      <label className="project-context-label" htmlFor="project-icon-letters">{t("project.menu-letters")}</label>
        <Input
          id="project-icon-letters"
          className="icon-letter"
          placeholder="Aa"
          maxLength={2}
          defaultValue={meta?.label?.startsWith("icon:") ? "" : meta?.label ?? ""}
          title={t("sidebar.letter-title")}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              const v = (e.target as HTMLInputElement).value.trim();
              onSetMeta(root, { ...meta, label: v || undefined });
              onClose();
            }
          }}
        />
      </div>
    </MenuPanelContent>
    </Popover>
  );
}

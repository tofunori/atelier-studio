// Un projet dans la colonne, et ses chats dessous. Un clic l'ouvre et le
// déplie ; un second clic sur le projet courant le replie. Le chevron plie et
// déplie sans quitter le travail en cours.
import { useRef, type MouseEvent, type ReactNode, type Ref } from "react";
import { ChevronRightIcon, EllipsisIcon, MessageSquareIcon } from "lucide-react";
import { t } from "../../lib/i18n";
import type { ProjMeta } from "../../lib/projectMeta";
import { signalLabel, type RailSignal } from "../../lib/railSignalLabel";
import { RailSignalMark } from "../RailSignalMark";
import { Input } from "../shadcn/input";
import { IconButton, RowButton } from "../ui";
import { LazyDropdownMenu, type LazyDropdownMenuItem } from "../ui/LazyDropdownMenu";
import { ProjectTile } from "./ProjectTile";
import type { RowDrag } from "./ThreadRow";

type ProjectRowProps = {
  name: string;
  /** racine du projet ; null pour les discussions libres */
  root: string | null;
  meta?: ProjMeta;
  symbol?: string;
  /** projet du travail en cours */
  current: boolean;
  /** aucun de ses chats n'est ouvert : c'est lui, la page */
  page: boolean;
  open: boolean;
  signal: RailSignal | null;
  /** une ligne par chat qui demande quelque chose */
  notes: string[];
  editing?: { ref: Ref<HTMLInputElement>; onCommit: (name: string) => void; onCancel: () => void };
  drag?: RowDrag;
  onClick: () => void;
  onToggle: () => void;
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  /** reçoit le bouton ⋯ : les panneaux que le menu ouvre s'y ancrent */
  menuItems: (anchor: () => HTMLElement | null) => LazyDropdownMenuItem[];
  /** action de plus au survol (synchronisation GitHub) */
  action?: ReactNode;
  children?: ReactNode;
};

/** Au survol : le menu ⋯ et le chevron, sur la fin de la rangée. */
function ProjectActs(p: ProjectRowProps) {
  const menuRef = useRef<HTMLButtonElement | null>(null);
  return (
    <span className="side-acts">
      {p.action}
      <LazyDropdownMenu
        open={p.menuOpen}
        onOpenChange={p.onMenuOpenChange}
        triggerRef={menuRef}
        label={t("project.actions")}
        align="start"
        className="side-menu"
        trigger={
          <IconButton size="s" className="side-act" label={t("project.actions")} aria-haspopup="menu">
            <EllipsisIcon size={14} />
          </IconButton>
        }
        items={p.menuItems(() => menuRef.current)}
      />
      <IconButton
        size="s"
        className="side-act side-fold"
        label={t(p.open ? "sidebar.project-fold" : "sidebar.project-unfold", { name: p.name })}
        onClick={p.onToggle}
      >
        <ChevronRightIcon size={12} />
      </IconButton>
    </span>
  );
}

function ProjectRename({ name, editing }: { name: string; editing: NonNullable<ProjectRowProps["editing"]> }) {
  return (
    <Input
      ref={editing.ref}
      className="side-rename"
      aria-label={t("projects.name")}
      defaultValue={name}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => editing.onCommit(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key !== "Escape") return;
        event.preventDefault();
        editing.onCancel();
      }}
    />
  );
}

export function ProjectRow(p: ProjectRowProps) {
  const { name, drag, editing, signal, open } = p;
  const said = p.notes.length ? p.notes : signal ? [signalLabel(signal)] : [];
  return (
    <li className="side-group" data-open={open || undefined} data-tour={p.current ? "project" : undefined}>
      <div
        className="side-item side-project"
        data-current={p.current || undefined}
        data-active={p.page || undefined}
        data-menu={p.menuOpen || undefined}
        data-over={drag?.over || undefined}
      >
        {editing ? (
          <ProjectRename name={name} editing={editing} />
        ) : (
          <RowButton
            className="side-row"
            aria-expanded={open}
            aria-current={p.page ? "page" : undefined}
            aria-label={signal ? `${name} · ${signalLabel(signal)}` : name}
            title={[name, p.root, ...said].filter(Boolean).join("\n")}
            draggable={drag ? true : undefined}
            onDragStart={drag?.onDragStart}
            onDragOver={drag?.onDragOver}
            onDragLeave={drag?.onDragLeave}
            onDrop={drag?.onDrop}
            onDragEnd={drag?.onDragEnd}
            onClick={p.onClick}
            onContextMenu={(event: MouseEvent) => { event.preventDefault(); p.onMenuOpenChange(true); }}
          >
            <span className="side-ico" aria-hidden="true">
              <ProjectTile meta={p.meta} symbol={p.symbol} glyph={p.root ? undefined : <MessageSquareIcon size={12} />} />
              <span className="side-corner"><RailSignalMark signal={signal} /></span>
            </span>
            <span className="side-label">{name}</span>
            {signal && !open && <span className="side-end" aria-hidden="true"><RailSignalMark signal={signal} /></span>}
          </RowButton>
        )}
        {!editing && <ProjectActs {...p} />}
      </div>
      {open && p.children}
    </li>
  );
}

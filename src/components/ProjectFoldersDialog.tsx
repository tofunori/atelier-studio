// Réglages d'un projet : son nom, ce que montre sa carte à l'ouverture, ses
// dossiers. Tout s'enregistre au fil de la saisie ; la fenêtre n'a donc pas de
// pied, et la croix suffit.
import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Folder, Plus } from "lucide-react";
import { LazyDialog } from "./ui/LazyDialog";
import { FormRow, FormRows } from "./ui/FormRow";
import { Button, CloseIcon, IconButton, InlineNotice, Select } from "./ui";
import { Input } from "./shadcn/input";
import { Switch } from "./shadcn/switch";
import { normalizeProjectFolders, type ProjectFolders, type ProjectFolder } from "../lib/projectFolders";
import type { ProjectDue } from "../lib/projectsHome";
import { shortPath } from "../lib/researchHome";
import { t } from "../lib/i18n";
import "./ProjectFolders.css";

const baseName = (path: string) => path.split("/").filter(Boolean).pop() || path;

/** Ce que montre la carte du projet sur l'écran d'ouverture : nom, revue et échéance. */
type ProjectCardMeta = { name?: string; journal?: string; due?: ProjectDue };

/** Le nom affiché (2026-11-14) : le dossier sur le disque ne change pas. */
function CardFields({ root, card, onChange }: {
  root: string; card?: ProjectCardMeta; onChange: (patch: ProjectCardMeta) => void;
}) {
  const due = card?.due;
  const setDue = (patch: Partial<ProjectDue>) => {
    const next = { date: due?.date ?? "", label: due?.label, ...patch };
    onChange({ due: next.date ? { date: next.date, ...(next.label?.trim() ? { label: next.label } : {}) } : undefined });
  };
  return (
    <FormRows>
      <FormRow label={t("projects.name")} hint={t("projects.name-hint")} htmlFor="project-name">
        <Input id="project-name" value={card?.name ?? ""} placeholder={baseName(root)}
          onChange={(e) => onChange({ name: e.target.value || undefined })} />
      </FormRow>
      <FormRow label={t("projects.journal")} htmlFor="project-journal">
        <Input id="project-journal" value={card?.journal ?? ""} placeholder={t("projects.journal-placeholder")}
          onChange={(e) => onChange({ journal: e.target.value || undefined })} />
      </FormRow>
      <FormRow label={t("projects.due")} htmlFor="project-due" className="project-due">
        <Input id="project-due" type="date" value={due?.date ?? ""} onChange={(e) => setDue({ date: e.target.value })} />
        <Input aria-label={t("projects.due-label")} value={due?.label ?? ""} placeholder={t("projects.due-label-placeholder")}
          disabled={!due?.date} onChange={(e) => setDue({ label: e.target.value })} />
      </FormRow>
    </FormRows>
  );
}

/** Le nom d'un dossier associé, tapé en entier avant d'être retenu : la liste
 *  enregistrée le nettoie, une espace en fin de mot y disparaîtrait. */
function FolderName({ folder, onRename }: { folder: ProjectFolder; onRename: (name: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const keep = () => {
    const name = draft?.trim();
    if (name && name !== folder.name) onRename(name);
    setDraft(null);
  };
  return (
    <Input
      className="project-folder-name"
      aria-label={t("project.folders-name")}
      value={draft ?? folder.name}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={keep}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
    />
  );
}

export default function ProjectFoldersDialog({ root, value, onChange, onClose, locked = false, card, onCardChange }: {
  root: string; locked?: boolean; value?: ProjectFolders; onChange: (value: ProjectFolders) => void; onClose: () => void;
  card?: ProjectCardMeta; onCardChange?: (patch: ProjectCardMeta) => void;
}) {
  const config = normalizeProjectFolders(root, value);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const update = (path: string, patch: Partial<ProjectFolder>) =>
    onChange({ ...config, folders: config.folders.map((folder) => (folder.path === path ? { ...folder, ...patch } : folder)) });

  async function add() {
    if (locked) return;
    setBusy(true);
    setError("");
    try {
      const selected = await open({ directory: true, multiple: false, title: t("project.folders-add") });
      if (typeof selected !== "string") return;
      const next = normalizeProjectFolders(root, {
        ...config, folders: [...config.folders, { path: selected, name: baseName(selected), access: "read", gallery: true }],
      });
      if (next.folders.length === config.folders.length) setError(t("project.folders-duplicate"));
      else onChange(next);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <LazyDialog open title={t("projects.settings")} closeLabel={t("action.close")} onOpenChange={(next) => { if (!next) onClose(); }}>
      {onCardChange && <CardFields root={root} card={card} onChange={onCardChange} />}
      <table className="project-folders">
        <thead>
          <tr>
            <th scope="col">{t("project.folders")}</th>
            <th scope="col">Codex</th>
            <th scope="col">{t("atelier.gallery-title")}</th>
            {config.folders.length > 0 && <td />}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <Folder size={16} aria-hidden="true" />
              <span className="project-folder-title">{baseName(root)}</span>
              <span className="project-folder-path" title={root}>{shortPath(root)}</span>
            </td>
            <td>{t("project.folders-write")}</td>
            <td>
              <Switch aria-label={t("project.folders-show", { name: baseName(root) })} checked={config.mainGallery}
                onCheckedChange={(mainGallery) => onChange({ ...config, mainGallery })} />
            </td>
            {config.folders.length > 0 && <td />}
          </tr>
          {config.folders.map((folder) => (
            <tr key={folder.path}>
              <td>
                <Folder size={16} aria-hidden="true" />
                <FolderName folder={folder} onRename={(name) => update(folder.path, { name })} />
                <span className="project-folder-path" title={folder.path}>{shortPath(folder.path)}</span>
              </td>
              <td>
                <Select
                  compact
                  disabled={locked}
                  ariaLabel={t("project.folders-access", { name: folder.name })}
                  value={folder.access}
                  onChange={(access) => update(folder.path, { access: access === "write" ? "write" : "read" })}
                  options={[
                    { value: "read", label: t("project.folders-read") },
                    { value: "write", label: t("project.folders-write") },
                  ]}
                />
              </td>
              <td>
                <Switch aria-label={t("project.folders-show", { name: folder.name })} checked={folder.gallery}
                  onCheckedChange={(gallery) => update(folder.path, { gallery })} />
              </td>
              <td>
                <IconButton size="s" disabled={locked} label={t("project.folders-remove", { name: folder.name })}
                  onClick={() => onChange({ ...config, folders: config.folders.filter((other) => other.path !== folder.path) })}>
                  <CloseIcon size={12} />
                </IconButton>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Button variant="ghost" className="project-folders-add" disabled={busy || locked} onClick={() => void add()}>
        <Plus aria-hidden="true" />
        {t("project.folders-add")}
      </Button>
      {config.folders.length > 0 && <p className="project-folders-note">{t("project.folders-note")}</p>}
      {locked && <p role="status" className="project-folders-note">{t("project.folders-running")}</p>}
      {error && <InlineNotice tone="error">{error}</InlineNotice>}
    </LazyDialog>
  );
}

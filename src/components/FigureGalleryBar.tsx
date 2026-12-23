// Gestes d'une image du disque (chat, noyau, visionneuse) : l'ouvrir dans la
// galerie ou l'y enregistrer. L'image est copiée dans le projet du chat
// (commande Tauri local_image_save_to_gallery), une seule fois.
import { useState, type ReactNode } from "react";
import { CheckIcon, LayoutGridIcon, SaveIcon } from "lucide-react";
import { t } from "../lib/i18n";
import { copyToGallery, useGalleryCopy } from "../lib/galleryCopies";
import { IconButton, showError } from "./ui";

export function FigureGalleryBar({ path, threadId, cell, size = "s", onOpened, children }: {
  path: string;
  threadId: string;
  cell?: number | null;
  size?: "s" | "m";
  /** La figure s'ouvre dans la galerie : la visionneuse s'efface. */
  onOpened?: () => void;
  /** Bouton placé avant « ouvrir » et « enregistrer » (agrandir). */
  children?: ReactNode;
}) {
  const saved = useGalleryCopy(threadId, path);
  const [saving, setSaving] = useState(false);
  const icon = size === "m" ? 16 : 14;

  async function save(): Promise<string | null> {
    setSaving(true);
    try {
      return await copyToGallery(threadId, path, cell);
    } catch (error) {
      void showError(error instanceof Error ? error.message : String(error));
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function open() {
    const rel = await save();
    if (!rel) return;
    window.dispatchEvent(new CustomEvent("chat-open-file", { detail: { rel, line: null } }));
    onOpened?.();
  }

  const saveLabel = saved ? t("kernel.figure-saved") : t("kernel.figure-save");
  return (
    <span className="figure-gallery-bar">
      {children}
      <IconButton size={size} label={t("kernel.figure-open")} title={t("kernel.figure-open")}
        disabled={saving} onClick={() => void open()}><LayoutGridIcon size={icon} /></IconButton>
      <IconButton size={size} label={saveLabel} title={saveLabel}
        disabled={saving || saved != null} onClick={() => void save()}>{saved ? <CheckIcon size={icon} /> : <SaveIcon size={icon} />}</IconButton>
    </span>
  );
}

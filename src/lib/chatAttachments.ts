import type { DraftAttachment } from "./chatDraftStore";

// Formats acceptes par le plus strict des providers image (Kimi). Les autres
// fichiers, y compris SVG/PDF/TEX, restent du contexte texte que l'agent peut
// ouvrir avec Read au lieu d'etre encodes comme une image.
const LOCAL_IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);

function extension(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function isLocalImageAttachment(attachment: DraftAttachment): boolean {
  return Boolean(attachment.path) && LOCAL_IMAGE_EXTENSIONS.has(extension(attachment.path!));
}

/** Nom d'un fichier collé (« coller-1787605830634.png », `pasted.rs`) :
 *  l'horodatage n'apprend rien à personne, un libellé le remplace à l'écran.
 *  Une image NOMMÉE (figure du projet) garde le sien. */
export function isPastedName(name: string): boolean {
  return /^(?:coller|paste[dr]?)[-_]\d{10,}/i.test(name);
}

/** Images du presse-papiers. Une capture y est parfois offerte en deux formats,
 *  tous deux nommés « image » : c'est la même. Des fichiers ont chacun leur nom.
 *  Un tableau copié d'un tableur vient avec son portrait : c'est le texte qu'on
 *  veut, l'agent le lit mieux. */
export function pastedImages(clipboard: DataTransfer): File[] {
  if (clipboard.getData("text/plain").trim() && /<table[\s>]/i.test(clipboard.getData("text/html"))) return [];
  const images = [...clipboard.items].flatMap((item) => (item.type.startsWith("image/") && item.getAsFile()) || []);
  const named = images.filter((image) => !/^image\.\w+$/i.test(image.name));
  return named.length ? named : images.slice(0, 1);
}

function resolveFromProject(path: string, projectRoot: string): string {
  if (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\")) {
    return path;
  }
  if (!projectRoot) return path;
  const root = projectRoot.replace(/[\\/]+$/, "");
  const relative = path.replace(/^\.\//, "").replace(/^[\\/]+/, "");
  return `${root}/${relative}`;
}

function resolvedPaths(attachments: DraftAttachment[], projectRoot: string): string[] {
  return [...new Set(attachments.map((attachment) => resolveFromProject(attachment.path!, projectRoot)))];
}

/** Chemins image prets pour les providers : images seulement, absolus et dedupliques. */
export function localImagePathsForAttachments(
  attachments: DraftAttachment[],
  projectRoot: string,
): string[] {
  return resolvedPaths(attachments.filter(isLocalImageAttachment), projectRoot);
}

/** Images à revoir dans la conversation : les mêmes, et les figures SVG. */
export function picturePathsForAttachments(attachments: DraftAttachment[], projectRoot: string): string[] {
  return resolvedPaths(attachments.filter((attachment) =>
    isLocalImageAttachment(attachment) || extension(attachment.path ?? "") === "svg"), projectRoot);
}

// Images et diagrammes qu'on peut voir en grand. Chaque aperçu déclare le sien
// (`PictureButton`) ; un clic ouvre la visionneuse, chargée à ce moment-là par
// `PictureHost`, sur tous ceux du même ensemble : un message, la rangée des
// pièces jointes, un cahier, le noyau (le plus proche parent `data-pictures`).
import type { ReactNode } from "react";
import { t } from "./i18n";

export type Picture = {
  name: string;
  /** Ce qui suit le nom dans la barre : « Cellule 12 », « Out[3] ». */
  meta?: string;
  /** Adresse déjà en main (data:, blob:, http:). Sinon celle de l'aperçu,
   *  sinon le fichier `path`. */
  src?: string;
  /** Un dessin au lieu d'une image : tracé au moment de l'ouvrir, à sa taille
   *  naturelle. Le SVG vient de l'app (diagramme), jamais d'un message. */
  drawing?: () => { svg: string; width: number; height: number };
  /** Fichier sur le disque : avec un chat, il se cite et entre au projet. */
  path?: string;
  threadId?: string | null;
  /** Cellule du noyau dont vient la figure. */
  cell?: number | null;
  /** Gestes propres à la surface, à la place de ceux d'un fichier. */
  actions?: (close: () => void) => ReactNode;
};

export type ShownPicture = Picture & { thumb: HTMLElement };
export type OpenedPictures = {
  pictures: ShownPicture[];
  start: number;
  opener: HTMLElement;
  /** Où rendre le focus en fermant : là où il était, le bouton ou la saisie. */
  focus: HTMLElement;
};

const declared = new WeakMap<Element, Picture>();
let listener: ((opened: OpenedPictures) => void) | null = null;

export function declarePicture(thumb: Element, picture: Picture): void {
  declared.set(thumb, picture);
}

/** La visionneuse de l'app écoute ici ; rend de quoi se retirer. */
export function onOpenPicture(next: (opened: OpenedPictures) => void): () => void {
  listener = next;
  return () => { if (listener === next) listener = null; };
}

/** Ouvre l'image de cet aperçu, avec celles qui l'entourent dans l'ordre. */
export function openPicture(opener: HTMLElement): void {
  const set = opener.closest("[data-pictures]");
  const thumbs = set ? [...set.querySelectorAll<HTMLElement>("[data-picture]")] : [opener];
  const pictures = thumbs.flatMap((thumb) => {
    const picture = declared.get(thumb);
    return picture ? [{ ...picture, thumb }] : [];
  });
  const start = pictures.findIndex((picture) => picture.thumb === opener);
  const active = document.activeElement;
  const focus = active instanceof HTMLElement && active !== document.body ? active : opener;
  if (start >= 0) listener?.({ pictures, start, opener, focus });
}

/** Une image collée s'enregistre « coller-1787605830634.png » : l'horodatage
 *  n'apprend rien, « Image collée » la nomme mieux. Une image qui a un nom à
 *  elle (figure du projet) le garde. */
export function isPastedName(name: string): boolean {
  return /^(?:coller|paste[dr]?)[-_]\d{10,}/i.test(name);
}

/** Nom à lire d'une image. Celles envoyées depuis l'iPhone sont rangées sous
 *  « <empreinte SHA-256>-IMG_0412.jpg » : l'empreinte s'en va. */
export function pictureName(nameOrPath: string): string {
  const last = nameOrPath.split(/[?#]/u, 1)[0].split(/[\\/]/u).filter(Boolean).pop() ?? "";
  const name = last.replace(/^[0-9a-f]{64}-/iu, "");
  return !name || isPastedName(name) ? t("context.pasted-image") : name;
}

/** Image désignée par un agent : un fichier du disque, ou l'image elle-même
 *  (`data:`), qui n'a pas de nom. */
export function pictureAt(reference: string): Picture {
  return /^(?:data|blob):/iu.test(reference)
    ? { name: t("picture.untitled"), src: reference }
    : { name: pictureName(reference), path: reference };
}

// Images collées. Le serveur range chacune dans un fichier, que l'agent lira.
// La demande porte un numéro et la réponse le rend : deux images collées
// ensemble gardent chacune son fichier et son aperçu.

export type PastedImage = {
  dataURL: string;
  /** Clé du brouillon qui l'attend ; `null` : la fenêtre Question rapide. */
  draft: string | null;
  /** Figure annotée d'un cahier : son nom, ce que l'agent en lit et ses notes. */
  figure?: { name: string; text: string; notes: { n: number; text: string }[] };
};

const saving = new Map<string, PastedImage>();

/** Message qui fait ranger l'image par le serveur. */
export function saveImageRequest(image: PastedImage) {
  const requestId = crypto.randomUUID();
  saving.set(requestId, image);
  return { type: "saveImage", requestId, dataURL: image.dataURL };
}

/** L'image dont parle une réponse `imageSaved`, rendue une seule fois. */
export function takeSavedImage(requestId: string): PastedImage | undefined {
  const image = saving.get(requestId);
  saving.delete(requestId);
  return image;
}

/** WebKit propose une image copiée sous plusieurs formats (TIFF et PNG), tous
 *  nommés « image.<format> » : un seul suffit, PNG d'abord. Des fichiers copiés
 *  dans le Finder ont leur nom à eux et restent tous. */
function distinctImages(files: File[]): File[] {
  const unnamed = files.filter((file) => /^image\.\w+$/iu.test(file.name));
  const kept = (unnamed.find((file) => file.type === "image/png") ?? unnamed[0])?.type;
  return files.filter((file) => !unnamed.includes(file) || file.type === kept);
}

function readDataURL(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

/** Lit les images du presse-papiers, dans leur ordre. `false` : il n'y en a
 *  pas, le collage suit son cours. */
export function readPastedImages(data: DataTransfer, each: (dataURL: string) => void): boolean {
  const files = distinctImages([...data.items]
    .filter((item) => item.type.startsWith("image/"))
    .flatMap((item) => item.getAsFile() ?? []));
  void Promise.all(files.map(readDataURL)).then((images) => {
    for (const image of images) if (image) each(image);
  });
  return files.length > 0;
}

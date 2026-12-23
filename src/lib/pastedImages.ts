/** Images du presse-papiers, dans leur ordre. WebKit propose une image copiée
 *  sous plusieurs formats (TIFF et PNG), tous nommés « image.<format> » : un seul
 *  suffit, PNG d'abord. Des fichiers copiés dans le Finder ont leur nom à eux et
 *  restent tous. Un tableau copié d'un tableur vient avec son portrait : c'est le
 *  texte qu'on veut, l'agent le lit mieux. */
export function pastedImages(clipboard: DataTransfer): File[] {
  if (clipboard.getData("text/plain").trim() && /<table[\s>]/iu.test(clipboard.getData("text/html"))) return [];
  const images = [...clipboard.items].flatMap((item) => (item.type.startsWith("image/") && item.getAsFile()) || []);
  const unnamed = images.filter((image) => /^image\.\w+$/iu.test(image.name));
  const kept = (unnamed.find((image) => image.type === "image/png") ?? unnamed[0])?.type;
  return images.filter((image) => !unnamed.includes(image) || image.type === kept);
}

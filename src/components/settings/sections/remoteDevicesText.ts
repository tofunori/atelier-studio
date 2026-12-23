// Textes du groupe « Appareils distants » de la section Général. L'app iPhone
// cite « Ajouter », « Copier le lien de connexion » et le chemin des Réglages
// mot pour mot (mobile-native, GalleryConnectionSheet) : les garder d'accord.
import { french } from "../../../lib/frenchSpaces";
import { getResolvedLanguage } from "../../../lib/i18n";

const FR = french({
  devices: "iPhone et iPad",
  devicesHint: "Atelier les relie à ce Mac par Tailscale.",
  add: "Ajouter",
  connected: "Connecté",
  lastSeen: (when: string) => `Dernière connexion : ${when}`,
  neverSeen: "Jamais connecté",
  forget: "Oublier",
  forgetDevice: (name: string) => `Oublier ${name}`,
  forgetTitle: (name: string) => `Oublier ${name} ?`,
  forgetText: "Son accès s’arrête tout de suite. Pour revenir, il faudra l’ajouter de nouveau.",
  stopped: "La connexion iPhone est arrêtée. Ouvre Tailscale, connecte-toi, puis relance Atelier.",
  added: (name: string) => `${name} est relié à ce Mac`,
  pairTitle: "Ajouter un appareil",
  pairText: "Copie le lien, puis sur l’iPhone ou l’iPad : Galerie › Connecter le Mac › Coller le lien du Mac.",
  address: "Adresse",
  code: "Code",
  copyLink: "Copier le lien de connexion",
  linkCopied: "Lien copié",
  expiresIn: (left: string) => `Expire dans ${left}`,
  expired: "Le code a expiré.",
  newCode: "Nouveau code",
  gateway: "Adresse de la passerelle",
  adminToken: "Jeton administrateur",
  adminHint: "Hors de l’app seulement. Conservé sur ce Mac.",
});

const EN: typeof FR = {
  devices: "iPhone and iPad",
  devicesHint: "Atelier connects them to this Mac over Tailscale.",
  add: "Add",
  connected: "Connected",
  lastSeen: (when) => `Last seen: ${when}`,
  neverSeen: "Never connected",
  forget: "Forget",
  forgetDevice: (name) => `Forget ${name}`,
  forgetTitle: (name) => `Forget ${name}?`,
  forgetText: "It loses access right away. To come back, it has to be added again.",
  stopped: "The iPhone connection is off. Open Tailscale, sign in, then restart Atelier.",
  added: (name) => `${name} is connected to this Mac`,
  pairTitle: "Add a device",
  pairText: "Copy the link, then on the iPhone or iPad: Galerie › Connecter le Mac › Coller le lien du Mac.",
  address: "Address",
  code: "Code",
  copyLink: "Copy connection link",
  linkCopied: "Link copied",
  expiresIn: (left) => `Expires in ${left}`,
  expired: "The code has expired.",
  newCode: "New code",
  gateway: "Gateway address",
  adminToken: "Administrator token",
  adminHint: "Outside the app only. Kept on this Mac.",
};

export const remoteDevicesText = () => (getResolvedLanguage() === "en" ? EN : FR);

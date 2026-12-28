// Textes du groupe « Appareils distants » de la section Général. L'app iPhone
// cite « Ajouter » et le chemin des Réglages mot pour mot (mobile-native,
// PairingView) : les garder d'accord.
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
  pairText: "Dans Atelier sur l’iPhone ou l’iPad, vise ce code. Ou copie le lien, puis colle-le dans l’app.",
  pairOutside: "Hors de l’app, l’adresse de ce Mac n’est pas connue : le lien et le code à viser se font dans Atelier.",
  scan: "Code à viser avec l’iPhone ou l’iPad",
  address: "Adresse",
  code: "Code",
  copyLink: "Copier le lien de connexion",
  expiresIn: (left: string) => `Expire dans ${left}`,
  expired: "Le code a expiré.",
  newCode: "Nouveau code",
  gateway: "Adresse de la passerelle",
  adminToken: "Jeton administrateur",
  adminHint: "Hors de l’app seulement. Jamais enregistré.",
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
  pairText: "In Atelier on the iPhone or iPad, aim at this code. Or copy the link and paste it into the app.",
  pairOutside: "Outside the app, this Mac’s address is not known: the link and the code to aim at are made in Atelier.",
  scan: "Code to aim at with the iPhone or iPad",
  address: "Address",
  code: "Code",
  copyLink: "Copy connection link",
  expiresIn: (left) => `Expires in ${left}`,
  expired: "The code has expired.",
  newCode: "New code",
  gateway: "Gateway address",
  adminToken: "Administrator token",
  adminHint: "Outside the app only. Never saved.",
};

export const remoteDevicesText = () => (getResolvedLanguage() === "en" ? EN : FR);

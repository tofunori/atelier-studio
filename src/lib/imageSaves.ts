// Images collées (2026-12-23) : le serveur les écrit dans un fichier, que l'agent
// lira. Une à la fois : la réponse d'un serveur d'avant cette version ne dit pas
// de quelle image elle parle, et une seule pèse déjà des dizaines de mégaoctets.
import { t } from "./i18n";

export type SavedImage = { path: string; name: string };
type SaveRequest = { type: "saveImage"; requestId: string; dataURL: string };
type Save = {
  request: SaveRequest;
  /** Partie sur la connexion actuelle, réponse attendue. */
  sent: boolean;
  /** Fois où sa réponse s'est perdue. */
  cuts: number;
  done: (image: SavedImage) => void;
  refuse: (reason: Error) => void;
};

const MEGA = 1 << 20;
/** La limite du serveur (`ws_dispatch.rs`), avant le codage en texte. */
const MAX_BYTES = 48 * MEGA;
const BUSY_DELAY_MS = 1000;
const ANSWER_MS = 60_000;

function dataURLOf(image: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(image);
  });
}

/** `send` rend `false` sans connexion : l'image attend `resume`. */
export function createImageSaves(send: (request: SaveRequest) => boolean) {
  const queue: Save[] = [];
  let watch = 0;
  const start = () => {
    window.clearTimeout(watch);
    if (!queue[0]) return;
    queue[0].sent = send(queue[0].request);
    if (queue[0].sent) watch = window.setTimeout(resume, ANSWER_MS);
  };
  const next = () => { const save = queue.shift()!; start(); return save; };
  /** Connexion revenue, ou réponse jamais venue : l'image repart. Celle qui
   *  coupe la connexion chaque fois qu'elle part ne repart plus. */
  function resume() {
    const first = queue[0];
    if (first?.sent && ++first.cuts > 1) next().refuse(new Error(t("app.image-cut")));
    else start();
  }
  return {
    async save(image: Blob | string): Promise<SavedImage> {
      const bytes = typeof image === "string" ? image.length * 3 / 4 : image.size;
      if (bytes > MAX_BYTES) {
        throw new Error(t("app.image-too-large", { size: Math.ceil(bytes / MEGA), max: MAX_BYTES / MEGA }));
      }
      const dataURL = typeof image === "string" ? image : await dataURLOf(image);
      return new Promise((done, refuse) => {
        queue.push({ request: { type: "saveImage", requestId: crypto.randomUUID(), dataURL }, sent: false, cuts: 0, done, refuse });
        if (queue.length === 1) start();
      });
    },

    /** Réponse du serveur ; `false` si elle ne parle pas d'une image. Un refus
     *  vient dans `imageSaved` ou, d'un serveur occupé ou plus ancien, en `error`. */
    answer(msg: {
      type?: string; requestType?: string; requestId?: string; retryable?: boolean;
      path?: string; error?: string; message?: string;
    }): boolean {
      const failed = msg.type === "error" && msg.requestType === "saveImage";
      if (!failed && msg.type !== "imageSaved") return false;
      const first = queue[0];
      if (!first?.sent || (msg.requestId && msg.requestId !== first.request.requestId)) return true;
      if (failed && msg.retryable) {
        first.sent = false;
        window.setTimeout(() => { if (queue[0] === first && !first.sent) start(); }, BUSY_DELAY_MS);
      } else if (msg.path) {
        next().done({ path: msg.path, name: msg.path.split("/").pop() || msg.path });
      } else {
        next().refuse(new Error(msg.error ?? msg.message ?? t("app.image-unsaved")));
      }
      return true;
    },

    resume,
  };
}

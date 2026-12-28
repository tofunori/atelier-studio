// Outils des essais de défilement du chat (page #chatlive, voir
// src/components/ChatLiveBench.tsx) : une réponse s'écrit pendant qu'un
// lecteur fait défiler, sélectionne ou ouvre quelque chose.

export type Image = {
  /** ms depuis le début du relevé */
  t: number;
  /** position du fil, et ce qui reste sous la vue */
  haut: number;
  reste: number;
  /** bouton « Aller en bas » affiché */
  bouton: boolean;
  /** place du repère dans la vue, null s'il n'est pas rendu */
  repere: number | null;
};

export type Piloteur = {
  /** Fil de `tours` questions et réponses, puis une question en cours. */
  commencer(options?: { tours?: number; outils?: number }): void;
  /** Une nouvelle question arrive dans le même fil depuis un autre appareil. */
  demander(): void;
  /** La réponse s'écrit : `mots` mots, `paquet` mots toutes les `cadence` ms. */
  ecrire(options: { mots: number; paquet?: number; cadence?: number; prefixe?: string }): Promise<void>;
  /** Le texte écrit est une narration : la suite du tour vient après. */
  poser(): void;
  /** Une commande, en cours ou finie, avec `lignes` lignes de sortie. */
  outil(id: string, fin?: boolean, lignes?: number, nom?: string): void;
  /** Une pensée : en direct, puis entière quand elle est finie. */
  penser(texte: string, fin?: boolean): void;
  /** Fin du tour ; `question` : la réponse attend une réponse, comme Claude le note. */
  finir(question?: boolean): void;
  /** Relève chaque image PEINTE jusqu'à `arreter()`, avec la place d'un repère :
   * le texte donné, ou « lecture » : le premier paragraphe entier de la vue. */
  relever(repere?: string): void;
  /** Début du paragraphe suivi, pour les messages d'échec. */
  suivi: string;
  arreter(): Image[];
  /** Le fil, comme le moteur WebKit le rend : positions entières. */
  positionsEntieres(): void;
  ecritures: number;
};
declare global { interface Window { __essai: Piloteur } }

/** Installé dans la page : sans référence extérieure, il est envoyé tel quel. */
export function installerPiloteur() {
  const FIL = "fil-essai";
  let sequence = 0;
  let tour = 0;
  let ecrit = "";
  let rang = 0;
  const meta = (durable = true) => {
    sequence += 1;
    return {
      schemaVersion: 1, eventId: `ev-${sequence}`, provider: "claude", threadId: FIL,
      turnId: `tour-${tour}`, sequence, ts: Date.now(), durable, origin: "provider",
    };
  };
  const mot = (n: number) => ["glacier", "albédo", "bilan", "fonte", "neige", "suie", "capteur", "saison"][n % 8];
  const phrase = (n: number, mots: number) =>
    `Phrase ${n} : ${Array.from({ length: mots }, (_, i) => mot(n + i)).join(" ")}.`;
  const recevoir = (event: unknown) => window.__fil!.recevoir(event as never);
  const fil = () => {
    const tous = document.querySelectorAll<HTMLElement>(".messages");
    return tous[tous.length - 1];
  };
  let images: Image[] = [];
  let releve = 0;
  const essai: Piloteur = {
    ecritures: 0,
    suivi: "",
    commencer({ tours = 4, outils = 0 } = {}) {
      const passe: unknown[] = [];
      for (let i = 0; i < tours; i += 1) {
        tour += 1;
        passe.push({ kind: "user", text: `Question ${i + 1}`, ts: Date.now(), meta: { ...meta(), messageId: `m-${tour}` } });
        passe.push({ kind: "text", text: Array.from({ length: 4 }, (_, p) => phrase(i * 4 + p, 40)).join("\n\n"), ts: Date.now(), meta: meta() });
        passe.push({ kind: "done", ok: true, stopped: false, ts: Date.now(), meta: meta() });
      }
      tour += 1;
      ecrit = "";
      rang = 0;
      passe.push({ kind: "user", text: "La question en cours", ts: Date.now(), meta: { ...meta(), messageId: `m-${tour}` } });
      window.__fil!.ouvrir(FIL, passe as never, Date.now());
      for (let i = 0; i < outils; i += 1) { essai.outil(`passe-${i}`, false); essai.outil(`passe-${i}`, true); }
    },
    demander() {
      tour += 1;
      ecrit = "";
      rang = 0;
      recevoir({ kind: "user", text: "Question à distance", ts: Date.now(), meta: { ...meta(), messageId: `m-${tour}` } });
      recevoir({ kind: "started", ts: Date.now(), meta: meta(false) });
      window.__fil!.enCours(Date.now());
    },
    ecrire({ mots, paquet = 3, cadence = 40, prefixe = "" }) {
      return new Promise((resolve) => {
        let reste = mots;
        let debut = prefixe;
        const id = setInterval(() => {
          if (reste <= 0) { clearInterval(id); resolve(); return; }
          let morceau = debut;
          debut = "";
          for (let i = 0; i < paquet && reste > 0; i += 1, reste -= 1) {
            rang += 1;
            // un repère nommé au début de chaque paragraphe de 60 mots
            morceau += rang % 60 === 1 ? `${rang > 1 ? "\n\n" : ""}Paragraphe-${Math.ceil(rang / 60)} ` : `${mot(rang)} `;
          }
          ecrit += morceau;
          recevoir({ kind: "delta", text: morceau, ts: Date.now(), meta: meta(false) });
        }, cadence);
      });
    },
    poser() {
      if (ecrit) recevoir({ kind: "text", text: ecrit, ts: Date.now(), meta: meta() });
      ecrit = "";
    },
    outil(id, fin = false, lignes = fin ? 3 : 0, nom = "Bash") {
      recevoir({
        kind: "tool_update", id, name: nom, detail: `commande ${id}`, input: { command: `commande ${id}` }, source: null,
        status: fin ? "completed" : "running",
        output: Array.from({ length: lignes }, (_, i) => `ligne ${i + 1} de ${id}`).join("\n"),
        ...(fin ? { durationMs: 800 } : {}), ts: Date.now(), meta: { ...meta(), itemId: id },
      });
    },
    penser(texte, fin = false) {
      recevoir({ kind: fin ? "thinking" : "thinking_delta", text: texte, ts: Date.now(), meta: meta(fin) });
    },
    finir(question = false) {
      essai.poser();
      if (question) recevoir({ kind: "tool", name: "__waiting", detail: "Je continue ?", ts: Date.now(), meta: meta() });
      recevoir({ kind: "done", ok: true, stopped: false, ts: Date.now(), meta: meta() });
      window.__fil!.enCours(null);
    },
    relever(repere) {
      images = [];
      const debut = performance.now();
      const canal = new MessageChannel();
      const m = fil();
      const haut = m.getBoundingClientRect().top;
      const debutDe = (el: Element) => (el.textContent ?? "").trim().slice(0, 40);
      const lu = repere === "lecture"
        ? [...m.querySelectorAll<HTMLElement>("p")].find((el) => el.getBoundingClientRect().top >= haut)
        : null;
      essai.suivi = lu ? debutDe(lu) : repere ?? "";
      // après la peinture : ce que l'œil a vu, corrections de l'image comprises
      canal.port1.onmessage = () => {
        const cible = essai.suivi
          ? [...m.querySelectorAll<HTMLElement>("p, li, button")].reverse()
            .find((el) => debutDe(el).startsWith(essai.suivi))
          : null;
        images.push({
          t: Math.round(performance.now() - debut),
          haut: m.scrollTop,
          reste: m.scrollHeight - m.clientHeight - m.scrollTop,
          bouton: document.querySelector(".ui-scroll-to-bottom")?.getAttribute("data-active") === "true",
          repere: cible ? cible.getBoundingClientRect().top - m.getBoundingClientRect().top : null,
        });
      };
      const image = () => { canal.port2.postMessage(0); releve = requestAnimationFrame(image); };
      cancelAnimationFrame(releve);
      releve = requestAnimationFrame(image);
    },
    arreter() {
      cancelAnimationFrame(releve);
      return images;
    },
    positionsEntieres() {
      const m = fil();
      const natif = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
      Object.defineProperty(m, "scrollTop", {
        configurable: true,
        get() { return Math.trunc(natif.get!.call(this)); },
        set(valeur: number) { essai.ecritures += 1; natif.set!.call(this, Math.trunc(valeur)); },
      });
    },
  };
  window.__essai = essai;
}

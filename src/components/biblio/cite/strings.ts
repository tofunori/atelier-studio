// Ce que « Citer » et « Cité dans » disent. Dans le chunk paresseux de la
// surface, comme biblioModel.ts : l'entrée JS est pleine.
import { french } from "../../../lib/frenchSpaces";
import { getResolvedLanguage } from "../../../lib/i18n";

/** Les refus du serveur (citing.rs) et de la page. `file` : le fichier en
 *  cause ; `target` : le document où l'on cite. */
type Refusals = Record<string, (file: string, target: string) => string>;

const FR = french({
  lang: "fr",
  citeIn: (name: string) => `Citer dans ${name}`,
  toChat: "Citer dans le chat",
  copyReference: "Copier la référence",
  copyKey: "Copier la clé",
  copyBibtex: "Copier le BibTeX",
  missing: "Cette référence n’a pas pu être lue dans ta bibliothèque Zotero.",
  inChat: (n: number) => (n > 1 ? `${n} références ajoutées au chat` : "Référence ajoutée au chat"),
  copied: {
    reference: (n: number) => (n > 1 ? `${n} références copiées` : "Référence copiée"),
    key: (n: number) => (n > 1 ? `${n} clés copiées` : "Clé copiée"),
    bibtex: (n: number) => (n > 1 ? `${n} entrées BibTeX copiées` : "Entrée BibTeX copiée"),
  },
  copyFailed: "La copie n’a pas pu se faire.",
  citedIn: "Cité dans",
  times: (n: number) => `${n} fois`,
  and: "et",
  refusals: {
    place: (_file, target) => `Place le curseur dans ${target}, puis cite de nouveau.`,
    "no-bib": (file) => `${file} ne déclare aucun fichier .bib.`,
    "zotero-bib": (file) => `${file} est exporté par Zotero et n’a pas encore cette référence.`,
    "bib-dirty": (file) => `Enregistre d’abord ${file}, puis cite de nouveau.`,
    "bib-broken": (file) => `Une entrée de ${file} ne se ferme pas : corrige-la, puis cite de nouveau.`,
    "bib-encoding": (file) => `${file} n’est pas en UTF-8 et ne peut pas recevoir cette référence.`,
    "read-only": (file) => `${file} est en lecture seule.`,
    outside: (file) => `${file} est hors du projet : ajoute la référence toi-même.`,
    busy: (file) => `${file} change en ce moment. Cite de nouveau.`,
    zotero: () => "Zotero n’a pas pu donner cette référence.",
    error: (_file, target) => `${target} n’a pas répondu. Rien n’a été cité.`,
  } as Refusals,
});

const EN: typeof FR = {
  lang: "en",
  citeIn: (name) => `Cite in ${name}`,
  toChat: "Cite in the chat",
  copyReference: "Copy reference",
  copyKey: "Copy key",
  copyBibtex: "Copy BibTeX",
  missing: "This reference couldn’t be read from your Zotero library.",
  inChat: (n) => (n > 1 ? `${n} references added to the chat` : "Reference added to the chat"),
  copied: {
    reference: (n) => (n > 1 ? `${n} references copied` : "Reference copied"),
    key: (n) => (n > 1 ? `${n} keys copied` : "Key copied"),
    bibtex: (n) => (n > 1 ? `${n} BibTeX entries copied` : "BibTeX entry copied"),
  },
  copyFailed: "Couldn’t copy.",
  citedIn: "Cited in",
  times: (n) => (n === 1 ? "once" : `${n} times`),
  and: "and",
  refusals: {
    place: (_file, target) => `Place the cursor in ${target}, then cite again.`,
    "no-bib": (file) => `${file} declares no .bib file.`,
    "zotero-bib": (file) => `${file} is exported by Zotero and doesn’t have this reference yet.`,
    "bib-dirty": (file) => `Save ${file} first, then cite again.`,
    "bib-broken": (file) => `An entry in ${file} is never closed: fix it, then cite again.`,
    "bib-encoding": (file) => `${file} isn’t UTF-8 and can’t take this reference.`,
    "read-only": (file) => `${file} is read-only.`,
    outside: (file) => `${file} is outside the project: add the reference yourself.`,
    busy: (file) => `${file} is changing right now. Cite again.`,
    zotero: () => "Zotero couldn’t provide this reference.",
    error: (_file, target) => `${target} didn’t answer. Nothing was cited.`,
  },
};

export const strings = () => (getResolvedLanguage() === "en" ? EN : FR);

// Messages sidecar que l'App ne traite pas elle-même : chacun est relayé tel
// quel aux surfaces intéressées (Git, Zotero, KB, articles, terminal…) par un
// CustomEvent sur `window`. Ajouter ici un type purement relayé plutôt que
// d'allonger handleMessage.
// Le store des intégrations écoute son événement dès l'import : l'importer ici
// garantit qu'il est prêt avant le premier message, même si aucune surface qui
// le lit (réglages, Connaissances, Calculs — chargées à la demande) n'est montée.
// Même raison pour le store du premier lancement (agents, outils manquants) :
// la décision d'ouvrir l'accueil se prend au premier setupStatus.
import "./integrations";
import "./setupEnvironment";
import { notifySetAside } from "./setAsideNotice";

type Relay = (msg: any) => { event: string; detail?: unknown };

const forward = (event: string): Relay => (msg) => ({ event, detail: msg });

const zotero = forward("zotero-reply");

const RELAYS: Record<string, Relay> = {
  frameChecked: forward("frame-checked"),
  // écran d'ouverture des projets : vignettes et création, corrélées par requestId
  projectCards: forward("project-cards"),
  projectCreated: forward("project-created"),
  // base de connaissances (plan 049) : retour d'épinglage relayé aux
  // surfaces intéressées (bouton browser, picker du composer)
  kbAdded: (msg) => ({
    event: "kb-source-added",
    detail: { ok: true, source: msg.source, refreshed: msg.refreshed, warning: msg.warning },
  }),
  kbError: (msg) => ({ event: "kb-source-added", detail: { ok: false, message: msg.message } }),
  kbSources: forward("kb-sources"),
  // intégrations distantes (Ragdoc, gbrain, NAS, grappes) : store lib/integrations
  integrations: forward("integrations-state"),
  // premier lancement / Réglages > Environnement : store lib/setupEnvironment.
  // Les réglages Modèles et Général lisent aussi setupStatus, mais sur la
  // socket brute : ce relais ne les prive de rien.
  setupStatus: forward("setup-status"),
  environmentStatus: forward("environment-status"),
  turnContextPreview: forward("turn-context-preview"),
  kbPromoted: (msg) => ({ event: "kb-source-promoted", detail: { id: msg.id } }),
  // page directe gbrain (plan 050 P4) : dialogue de la surface
  kbPagePreview: forward("kb-page-preview"),
  kbPageWritten: forward("kb-page-written"),
  articleDraftText: forward("article-draft-text"),
  // espace Ragdoc : revue d'article, état du corpus, PDF Zotero à importer
  articleReview: forward("ragdoc-workspace-response"),
  ragdocStatus: forward("ragdoc-workspace-response"),
  ragdocZotero: forward("ragdoc-workspace-response"),
  // import d'article (plan 053) : le dialogue corrèle par requestId
  articleImported: forward("article-imported"),
  articleWritten: forward("article-written"),
  articleError: forward("article-error"),
  // étape de conversion en direct (upload, conversion, métadonnées…)
  articleProgress: forward("article-progress"),
  articleListed: forward("article-listed"),
  // lecture seule d'une page du dépôt : le lecteur corrèle par slug
  gbrainPage: forward("gbrain-page"),
  ragdocPage: forward("ragdoc-page"),
  ragdocResults: forward("kb-ragdoc-results"),
  // texte stocké d'une source de la base : le lecteur corrèle par id
  sourceText: forward("source-text"),
  // cartes « article » des pièces jointes du chat (lib/chatFileCards)
  fileCards: forward("file-cards"),
  // recherche du corpus NAS (plan 050 P3) — consommée par la surface
  // Connaissances ; l'échec voyage dans detail.error, en place
  gbrainResults: (msg) => ({
    event: "kb-gbrain-results",
    detail: { query: msg.query, results: msg.results ?? [], error: msg.error ?? null },
  }),
  localServers: (msg) => ({ event: "local-servers", detail: msg.servers }),
  termData: (msg) => ({ event: `term-data:${msg.termId}`, detail: msg.data }),
  termExit: (msg) => ({ event: `term-exit:${msg.termId}` }),
  gitStatus: forward("git-status"),
  gitDiff: forward("git-diff"),
  gitLog: forward("git-log"),
  gitCommitDetails: forward("git-commit-details"),
  gitCommitFileDiff: forward("git-commit-file-diff"),
  gitHistoryActionDone: forward("git-history-action"),
  gitCommitError: forward("git-commit-error"),
  commitMsg: forward("commit-msg"),
  // Forward the request id so the instruction editor ignores stale replies.
  consigneReformulee: forward("consigne-reformulee"),
  // Réglages › Spécialistes : import en lecture seule depuis Claude Science.
  claudeScienceImport: forward("claude-science-import"),
  // Réglages › Mémoire et cartes de souvenir : lib/memoire corrèle par requestId.
  memories: forward("memoire-reponse"),
  memorySaved: forward("memoire-reponse"),
  memoryDeleted: forward("memoire-reponse"),
  memoryClaudeScience: forward("memoire-reponse"),
  memoryImported: forward("memoire-reponse"),
  mcpServers: forward("mcp-servers"),
  skillsDuMac: forward("skills-du-mac"),
  specialistSkillsCopied: forward("skills-copies"),
  imageGenerated: forward("image-generated"),
  ledger: forward("ledger"),
  // Bibliothèque : la surface corrèle les huit réponses par requestId.
  zoteroLibrary: zotero,
  zoteroArticle: zotero,
  zoteroFind: zotero,
  zoteroMark: zotero,
  zoteroFollow: zotero,
  zoteroPdfs: zotero,
  zoteroFile: zotero,
  zoteroPhrase: zotero,
  zoteroCites: forward("zotero-cites"),
  zoteroPdfsState: (msg) => ({ event: "zotero-pdfs", detail: msg.search }),
  zoteroAddResult: forward("zotero-add-result"),
  gitChanged: forward("git-changed"),
  gitStageDone: forward("git-changed"),
  gitUnstageDone: forward("git-changed"),
  // « Restaurer » : dire où est partie la version écartée (Corbeille, ou
  // .git/atelier-trash/ en repli) — sinon le fichier disparaît sans trace.
  gitRevertFileDone: (msg) => {
    notifySetAside(msg.trashedTo, "restore");
    return { event: "git-changed", detail: msg };
  },
  gitCommitDone: forward("git-changed"),
  gitUndoLastTurnDone: (msg) => {
    notifySetAside(msg.setAsideTo, "rewind");
    return { event: "git-changed", detail: msg };
  },
  gitUndoLastTurnError: forward("git-undo-error"),
  gitSyncDone: forward("git-sync-done"),
  // un projet venu de GitHub : le compte et les dépôts, puis recevoir et envoyer
  github: forward("github-event"),
  gitSyncState: forward("git-sync"),
  qaPromoted: forward("qa-promoted"),
  qaPromoteError: forward("qa-promote-error"),
  reviews: forward("reviews-list"),
  qaEvent: forward("qa-event"),
  zoteroChanged: forward("zotero-changed"),
  sessions: (msg) => ({ event: "sessions-list", detail: msg.sessions }),
  narvalStatus: forward("narval-message"),
  narvalSnapshot: forward("narval-message"),
  narvalDirectory: forward("narval-message"),
  narvalJobDetail: forward("narval-message"),
  narvalRunFiles: forward("narval-message"),
  narvalText: forward("narval-message"),
  computeSnapshot: forward("compute-message"),
  computeLog: forward("compute-message"),
  computeForgotRun: forward("compute-message"),
  // noyau Python persistant du fil (chantier 5) : panneau Cellules
  kernelCells: forward("kernel-cells"),
  kernelCell: forward("kernel-cell"),
  kernelStatus: forward("kernel-status"),
  kernelStopped: forward("kernel-stopped"),
  kernelCommand: forward("kernel-command"),
  kernelReplay: forward("kernel-replay"),
  kernelResume: forward("kernel-resume"),
  // cahiers Jupyter .ipynb et moteur ZeroMQ
  notebookCommand: forward("notebook-command"),
  notebookEvent: forward("notebook-event"),
  // calculs lancés par l'agent (chantier 4) : réponse au clic de la carte,
  // fiches d'hôte de Calculs › Hôtes
  computeJobDecision: forward("compute-job-decision"),
  computeHosts: forward("compute-hosts"),
};

/** Relaie `msg` s'il est d'un type purement relayé ; renvoie `true` si c'est le cas. */
export function relaySidecarMessage(msg: any): boolean {
  if (msg.type === "galleryCommand") {
    if (msg.command) window.dispatchEvent(new CustomEvent("atelier-gallery-command", { detail: msg.command }));
    return true;
  }
  const relay = Object.prototype.hasOwnProperty.call(RELAYS, msg.type) ? RELAYS[msg.type] : undefined;
  if (!relay) return false;
  const out = relay(msg);
  window.dispatchEvent("detail" in out ? new CustomEvent(out.event, { detail: out.detail }) : new CustomEvent(out.event));
  return true;
}

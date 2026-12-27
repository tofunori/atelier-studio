/** Bandeau global d'App (connexion sidecar, reçus d'envoi, CLI manquant…). */
export type AppBanner = {
  kind?: "connection";
  requestType?: string;
  clientMessageId?: string;
  threadId?: string;
  agentThreadId?: string;
  projectRoot?: string;
  /** Titre en tête de la ligne ; sans lui, le texte seul. */
  title?: string;
  text: string;
  /** Envoi dont on ne sait pas s’il est arrivé : l’action le vérifie. */
  uncertain?: boolean;
  actionLabel?: string;
  onAction?: () => void;
  closable?: boolean;
};

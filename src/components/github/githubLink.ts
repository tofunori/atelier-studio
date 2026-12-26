// Demander quelque chose à GitHub par le serveur Rust, et entendre ce qui
// revient (ws_router/github.rs). Les réponses arrivent quand elles arrivent :
// `requestId` dit à qui elles vont.
import { useCallback, useEffect, useRef, useState } from "react";
import { wsSend } from "../../lib/wsBus";
import type { GitHubError } from "../../lib/githubSync";

export type GitHubAccount = { login: string; name: string; source: "atelier" | "gh"; kept: boolean };
export type GitHubRepo = { owner: string; name: string; private: boolean; archived: boolean; pushedAt: string | null; size: number };

export type GitHubEvent = { requestId: string; error?: GitHubError | null } & (
  | { event: "status"; account?: GitHubAccount | null; canLink?: boolean; folder?: string | null }
  | { event: "code"; userCode: string; verificationUri: string }
  | { event: "linkFailed" }
  | { event: "repos"; repos?: GitHubRepo[]; local?: Record<string, string> }
  | { event: "cloning"; percent: number; received: number }
  | { event: "cloned"; root?: string; existing?: boolean }
);
export type GitHubStatus = Extract<GitHubEvent, { event: "status" }>;

/** Écoute les réponses, et rend de quoi demander : `ask` dit faux si la
 *  liaison avec le serveur est coupée. */
export function useGitHub(onEvent: (event: GitHubEvent) => void) {
  const [id] = useState(() => `gh-${Math.random().toString(36).slice(2)}`);
  const latest = useRef(onEvent);
  useEffect(() => { latest.current = onEvent; });
  useEffect(() => {
    const listen = (event: Event) => {
      const said = (event as CustomEvent).detail as GitHubEvent;
      if (said?.requestId === id) latest.current(said);
    };
    window.addEventListener("github-event", listen);
    return () => window.removeEventListener("github-event", listen);
  }, [id]);
  return useCallback((action: string, more: object = {}) => wsSend({ type: "github", action, requestId: id, ...more }), [id]);
}

/** « propriétaire/nom » d'une adresse GitHub, ou null. Le serveur relit
 *  l'adresse lui-même (atelier-github/src/address.rs). */
export function repoOf(text: string): string | null {
  const said = text.trim();
  const part = "([A-Za-z0-9-]{1,39})/([A-Za-z0-9._-]{1,100}?)(?:\\.git)?";
  const found = new RegExp(`^(?:(?:https?|ssh)://(?:[^/@]+@)?|git@)?(?:www\\.)?github\\.com[/:]${part}(?:[/?#].*)?$`, "i").exec(said)
    ?? new RegExp(`^${part}$`).exec(said);
  return found ? `${found[1]}/${found[2]}` : null;
}

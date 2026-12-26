// Relier un compte GitHub : un code à recopier sur github.com, puis l'attente.
// Le mot de passe se tape chez GitHub, jamais ici ; le jeton reste côté Rust,
// dans le trousseau du système.
import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Button, Spinner, showInfo, useCopy } from "../ui";
import { DialogSurface } from "../ui/DialogSurface";
import type { GitHubError } from "../../lib/githubSync";
import { githubError, githubText } from "./githubText";
import { useGitHub, type GitHubStatus } from "./githubLink";
import "./github.css";

export function GitHubLinkDialog(p: { onLinked: (status: GitHubStatus) => void; onClose: () => void }) {
  const text = githubText();
  const [code, setCode] = useState<{ userCode: string; verificationUri: string } | null>(null);
  const [error, setError] = useState<GitHubError | null>(null);
  const { copy } = useCopy();
  const ask = useGitHub((said) => {
    if (said.event === "code") setCode(said);
    else if (said.event === "linkFailed") { setCode(null); setError(said.error ?? { code: "offline" }); }
    else if (said.event === "status") {
      if (said.account && !said.account.kept) void showInfo(text.notKept);
      p.onLinked(said);
    }
  });
  const start = () => {
    setCode(null);
    setError(ask("link") ? null : { code: "server" });
  };
  useEffect(() => {
    start();
    return () => { ask("cancelLink"); };
    // une demande par ouverture ; « Réessayer » en refait une
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const go = () => {
    if (error) { start(); return; }
    if (!code) return;
    copy(code.userCode);
    void openUrl(code.verificationUri).catch(() => {});
  };
  return (
    <DialogSurface
      open
      size="s"
      title={text.linkTitle}
      description={text.linkHelp}
      closeLabel={text.close}
      onOpenChange={(open) => { if (!open) p.onClose(); }}
      onSubmit={go}
      error={error && githubError(error)}
      footerStart={!error && <span className="gh-wait"><Spinner size={12} aria-hidden="true" />{text.waiting}</span>}
      footer={
        <>
          <Button variant="ghost" onClick={p.onClose}>{text.cancel}</Button>
          <Button variant="primary" type="submit" disabled={!code && !error}>{error ? text.retry : text.copyAndOpen}</Button>
        </>
      }
    >
      {error ? null : (
        <div className="gh-code">
          <strong aria-label={text.code}>{code?.userCode ?? "\u00a0"}</strong>
          <span>{text.codeHelp}</span>
        </div>
      )}
    </DialogSurface>
  );
}

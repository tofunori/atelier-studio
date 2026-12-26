// Réglages › Général › GitHub : le compte relié, et si un projet reçoit
// à l'ouverture. Le même compte sert à la fenêtre « Depuis GitHub ».
import { useEffect, useState } from "react";
import { Group, Row, Toggle } from "../primitives";
import { receivesOnOpen, setReceivesOnOpen } from "../../../lib/githubSync";
import { githubError, githubText } from "../../github/githubText";
import { useGitHub, type GitHubStatus } from "../../github/githubLink";
import { GitHubLinkDialog } from "../../github/GitHubLinkDialog";
import { Button } from "../../ui";

export function GitHubGroup(p: { connected: boolean; onSaved: () => void }) {
  const text = githubText();
  const [status, setStatus] = useState<GitHubStatus | null>(null);
  const [linking, setLinking] = useState(false);
  const [receives, setReceives] = useState(receivesOnOpen);
  const ask = useGitHub((said) => { if (said.event === "status") setStatus(said); });
  useEffect(() => { if (p.connected) ask("status"); }, [p.connected, ask]);

  const account = status?.account;
  const desc = !status ? "…"
    : account ? (account.source === "gh" ? text.accountByGh(account.login) : account.login)
      : status.error ? githubError(status.error)
        : status.canLink ? text.accountNone : text.linkByGh;
  return (
    <Group label="GitHub">
      <Row title={text.account} desc={desc}>
        {account?.source === "atelier" && <Button onClick={() => { ask("unlink"); p.onSaved(); }}>{text.unlink}</Button>}
        {/* hors ligne, le compte est peut-être déjà là */}
        {status && !account && status.canLink && status.error?.code !== "offline" && <Button onClick={() => setLinking(true)}>{text.link}</Button>}
      </Row>
      <Row title={text.receiveOnOpen} desc={text.receiveOnOpenHelp}>
        <Toggle label={text.receiveOnOpen} checked={receives}
          onChange={(on) => { setReceives(on); setReceivesOnOpen(on); p.onSaved(); }} />
      </Row>
      {linking && (
        <GitHubLinkDialog onClose={() => setLinking(false)} onLinked={(now) => { setLinking(false); setStatus(now); p.onSaved(); }} />
      )}
    </Group>
  );
}

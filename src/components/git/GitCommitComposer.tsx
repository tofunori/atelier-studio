import { AlertCircleIcon, SparklesIcon, TextIcon } from "lucide-react";
import { t } from "../../lib/i18n";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../shadcn/collapsible";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "../shadcn/input-group";
import { Spinner } from "../shadcn/spinner";
import { Textarea } from "../shadcn/textarea";
import { Button } from "../ui/Button";
import type { GitSurfaceController } from "./useGitSurfaceController";

export function GitCommitComposer({ controller }: { controller: GitSurfaceController }) {
  const {
    stagedCount,
    status,
    commitMsg,
    commitDescription,
    generationScope,
    generating,
    commitBusy,
    commitAndPush,
    showDescription,
    syncNote,
    commitError,
  } = controller;
  const disabled = !commitMsg.trim() || stagedCount === 0 || commitBusy || generating;
  const hasCommitDetails = Boolean(commitMsg.trim() || commitDescription.trim());
  const statusText = commitError
    ?? (generating
      ? t("git.generation-note")
      : syncNote || (stagedCount > 0
        ? t("git.ready-n", { n: stagedCount, plural: stagedCount > 1 ? "s" : "" })
        : t("git.ready-stage-required")));
  const generateLabel = generating
    ? t("git.generating-ai")
    : hasCommitDetails
      ? t("git.regenerate-ai")
      : t("git.generate-ai");
  const descriptionLabel = showDescription ? t("git.hide-description") : t("git.add-description");
  const commitLabel = t("git.commit-branch", { branch: status?.branch ?? t("git.branch-fallback") });

  return (
    <form className="git-commit-zone" onSubmit={(event) => {
      event.preventDefault();
      controller.createCommit(false);
    }}>
      <Collapsible open={showDescription} onOpenChange={controller.setShowDescription} className="git-commit-fields">
        <InputGroup className="git-summary-group">
          <InputGroupInput
            ref={controller.commitInputRef}
            aria-label={t("git.commit-placeholder")}
            value={commitMsg}
            onChange={(event) => controller.editCommitMessage(event.target.value)}
            placeholder={t("git.commit-placeholder")}
            readOnly={generating || commitBusy}
          />
          <InputGroupAddon align="inline-end">
            <CollapsibleTrigger render={
              <InputGroupButton size="icon-xs" aria-label={descriptionLabel} title={descriptionLabel} />
            }>
              <TextIcon />
            </CollapsibleTrigger>
            <InputGroupButton
              size="icon-xs"
              aria-busy={generating || undefined}
              aria-label={generateLabel}
              title={generateLabel}
              disabled={!generationScope || generating || commitBusy}
              onClick={controller.generateCommitMessage}
            >
              {generating
                ? <Spinner aria-hidden role={undefined} aria-label={undefined} />
                : <SparklesIcon />}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
        <CollapsibleContent>
          <Textarea
            className="git-commit-description"
            aria-label={t("git.description-placeholder")}
            value={commitDescription}
            onChange={(event) => controller.setCommitDescription(event.target.value)}
            placeholder={t("git.description-placeholder")}
            readOnly={generating || commitBusy}
          />
        </CollapsibleContent>
      </Collapsible>

      <div className="git-commit-actions">
        <span
          className={`git-commit-status${commitError ? " is-error" : ""}`}
          role={commitError ? "alert" : "status"}
          aria-live={commitError ? "assertive" : "polite"}
          title={statusText}
        >
          {commitError && <AlertCircleIcon aria-hidden="true" />}
          <span>{statusText}</span>
        </span>
        <span className="git-commit-buttons">
          <Button variant="ghost" loading={commitBusy && commitAndPush} disabled={disabled} onClick={() => controller.createCommit(true)}>
            {t("git.commit-push")}
          </Button>
          <Button
            variant="primary"
            type="submit"
            loading={commitBusy && !commitAndPush}
            disabled={disabled}
            aria-label={commitLabel}
            title={commitLabel}
          >
            {t("action.commit")}
          </Button>
        </span>
      </div>
    </form>
  );
}

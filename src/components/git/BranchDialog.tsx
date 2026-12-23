import { useState } from "react";
import { t } from "../../lib/i18n";
import { Input } from "../shadcn/input";
import { Button } from "../ui/Button";
import { DialogSurface } from "../ui/DialogSurface";
import { FormField } from "../ui/FormRow";
import { gitText } from "./gitText";

/** Un nom de branche s'écrit sans espace ni signe réservé par Git : le champ
 *  les remplace pendant la frappe plutôt que de refuser après coup. */
const branchName = (typed: string) => typed.replace(/\s+/g, "-").replace(/[~^:?*[\\]/g, "");

/** Nommer une branche. `sha` : elle part de ce commit, pas de l'état actuel. */
export function BranchDialog({ sha, branches, onCreate, onClose }: {
  sha?: string;
  branches: string[];
  onCreate: (name: string) => void;
  onClose: () => void;
}) {
  const text = gitText();
  const [name, setName] = useState("");
  const taken = branches.includes(name);
  return (
    <DialogSurface
      open
      size="s"
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={sha ? text.branchHere : text.newBranch}
      description={sha ? text.branchHereHelp(sha) : text.newBranchHelp}
      closeLabel={t("action.close")}
      error={taken && text.nameTaken}
      onSubmit={() => {
        if (!name || taken) return;
        onCreate(name);
        onClose();
      }}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t("action.cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!name || taken}>{text.createBranch}</Button>
        </>
      )}
    >
      <FormField label={text.name} htmlFor="git-branch-name">
        <Input id="git-branch-name" autoFocus autoComplete="off" spellCheck={false} aria-invalid={taken || undefined}
          placeholder={text.nameExample} value={name} onChange={(event) => setName(branchName(event.target.value))} />
      </FormField>
    </DialogSurface>
  );
}

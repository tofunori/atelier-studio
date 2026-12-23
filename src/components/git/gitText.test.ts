import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLanguage } from "../../lib/i18n";
import { gitDone, gitRefusal, gitText } from "./gitText";

beforeEach(() => setLanguage("fr"));
afterEach(() => setLanguage("en"));

describe("gitRefusal", () => {
  it.each([
    ["! [rejected] main -> main (fetch first)\nerror: failed to push some refs to 'depot'", "remoteAhead"],
    ["! [remote rejected] main -> main (protected branch hook declined)", "remoteRefuses"],
    ["fatal: Not possible to fast-forward, aborting.", "diverged"],
    ["fatal: unable to access 'https://example.org/': Could not resolve host: example.org", "unreachable"],
    ["remote: Repository not found.\nfatal: Could not read from remote repository.", "accessDenied"],
    ["There is no tracking information for the current branch.", "noRemoteBranch"],
    ["fatal: No configured push destination.", "noRemote"],
    ["error: could not revert 1a2b3c4... Corrige l’axe", "cannotRevert"],
    ["CONFLICT (content): Merge conflict in notes.md", "conflict"],
    ["error: the branch 'essai' is not fully merged", "notMerged"],
    ["fatal: 'a..b' is not a valid branch name", "badName"],
    ["fatal: Unable to create '/projet/.git/index.lock': File exists.", "gitBusy"],
    ["*** Please tell me who you are.", "noIdentity"],
    ["Des changements sont en cours : enregistre-les d’abord dans un commit.", "pendingRefusal"],
    ["L’historique a changé entre-temps : actualise-le, puis recommence.", "historyMoved"],
  ] as const)("%s", (raw, name) => {
    expect(gitRefusal(raw)).toBe(gitText()[name]);
  });

  it("nomme les fichiers en cause, même avec une parenthèse dans leur nom", () => {
    expect(gitRefusal("Des fichiers ont été créés depuis ce tour (relevé (1).csv, b.py) : range-les d’abord. Rien n’a été modifié."))
      .toBe(gitText().newFiles("relevé (1).csv, b.py"));
  });

  it("laisse passer une raison inconnue, sans les conseils de ligne de commande", () => {
    expect(gitRefusal("error: quelque chose d’inattendu\nhint: use git push --force"))
      .toBe("error: quelque chose d’inattendu");
  });
});

describe("gitDone", () => {
  it("dit ce qui vient d’arriver", () => {
    expect(gitDone("switch", "essai")).toBe(gitText().switched("essai"));
    expect(gitDone("pull", "Already up to date.")).toBe(gitText().upToDate);
    expect(gitDone("pull", "Updating 1a2b3c4..5d6e7f8")).toBe(gitText().pulled);
    // `reset` répond par un objet, pas par une phrase
    expect(gitDone("reset", { safetyRef: "refs/atelier/safety/reset-1" })).toBe(gitText().resetDone);
  });
});

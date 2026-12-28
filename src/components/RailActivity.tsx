// Conversions d'articles en cours, au pied de la colonne : « ce qui tourne sans
// toi ». Les agents, eux, se lisent sur leur chat. Règle de fond : AUCUNE
// progression inventée, l'anneau tourne, il ne se remplit pas.
import { useEffect, useState, useSyncExternalStore } from "react";
import { CheckIcon, FileIcon, ListChecksIcon, XIcon } from "lucide-react";
import {
  articleImportSnapshot, fileName, openArticleDialog, stageLabel, subscribeArticleImport,
  type ArticleJob,
} from "../lib/articleImports";
import { t } from "../lib/i18n";
import { LazyDropdownMenu } from "./ui/LazyDropdownMenu";
import { RowButton } from "./ui/RowButton";
import "./RailActivity.css";

export const MAX_PASTILLES = 5;
/** Un succès s'efface ; un échec attend qu'on le regarde. */
export const DONE_LINGER_MS = 10_000;

type State = "running" | "review" | "done" | "failed";
type Item = { id: string; label: string; state: State; detail: string };

const GLYPH = { running: FileIcon, review: ListChecksIcon, done: CheckIcon, failed: XIcon } as const;

/** Ce qu'un import a à dire ici : il tourne, il attend un accord, il a échoué
 *  ou il vient d'aboutir. Un PDF encore en file, un doublon ou un brouillon
 *  écarté ne tournent pas : la file de Ragdoc les montre. */
const STATE: Partial<Record<ArticleJob["phase"], State>> = {
  converting: "running", writing: "running", ready: "review", error: "failed", done: "done",
};

/** L'infobulle dit l'étape en cours : c'est souvent le seul endroit regardé
 *  pendant qu'une conversion tourne en arrière-plan. */
function detailOf(job: ArticleJob) {
  switch (job.phase) {
    case "error": return t("rail.act-failed");
    case "done": return t("kbs.job-done");
    case "ready": return t("rail.act-review");
    case "converting": return stageLabel(job);
    default: return t("rail.act-converting");
  }
}

/** Une réussite s'efface après un court délai : la trace durable vit dans la
 *  surface Connaissances, pas dans une pastille qui s'accumule. */
function itemsOf(jobs: readonly ArticleJob[]): Item[] {
  return jobs.flatMap((job) => {
    const state = STATE[job.phase];
    if (!state || (state === "done" && Date.now() - (job.doneAt ?? 0) >= DONE_LINGER_MS)) return [];
    return [{ id: job.requestId, label: fileName(job.path), state, detail: detailOf(job) }];
  });
}

export default function RailActivity() {
  const { jobs } = useSyncExternalStore(subscribeArticleImport, articleImportSnapshot);
  const [menuOpen, setMenuOpen] = useState(false);
  const [, setTick] = useState(0);
  const items = itemsOf(jobs);

  // Rien n'annonce qu'un délai est passé : relire tant qu'il en reste un.
  const lingering = items.some((item) => item.state === "done");
  useEffect(() => {
    if (!lingering) return;
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [lingering]);

  if (items.length === 0) return null;
  const more = items.slice(MAX_PASTILLES);

  return (
    <div className="rail-activity" role="group" aria-label={t("rail.activity")}>
      {items.slice(0, MAX_PASTILLES).map(({ id, label, state, detail }) => {
        const Glyph = GLYPH[state];
        return (
          <RowButton key={id} className="rail-act" data-state={state} title={`${label} · ${detail}`} aria-label={`${label} · ${detail}`}
            onClick={() => openArticleDialog(id)}>
            <Glyph size={12} aria-hidden="true" />
          </RowButton>
        );
      })}
      {more.length > 0 && (
        <LazyDropdownMenu
          open={menuOpen}
          onOpenChange={setMenuOpen}
          align="start"
          label={t("rail.activity")}
          trigger={<RowButton className="rail-act-more">+{more.length}</RowButton>}
          items={more.map((item) => ({
            key: item.id,
            label: `${item.label} · ${item.detail}`,
            onSelect: () => openArticleDialog(item.id),
          }))}
        />
      )}
    </div>
  );
}

// Un passage cité dans le chat : un lien de passage SEUL dans son paragraphe
// (lonePassageRef, md.tsx). Toute la carte mène au passage, dans le PDF pour
// Zotero, dans les Connaissances pour gbrain et Ragdoc ; son texte se
// sélectionne, ses références s'ouvrent, et elle s'épingle aux preuves
// (pinPassage/unpinPassage).
import { useMemo, useState, useSyncExternalStore, type MouseEvent } from "react";
import { ArrowRightIcon, PinIcon } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { evidencePinsSnapshot, isPinned, subscribeEvidencePins } from "../../lib/evidencePins";
import { t } from "../../lib/i18n";
import { normalizeMathDelimiters } from "../../lib/markdown";
import { useIsShown } from "../../lib/shownPassage";
import { wsSend } from "../../lib/wsBus";
import { CopyButton, IconButton, RowButton, Tooltip } from "../ui";
import { cx } from "../ui/internal";
import { ArticleCite } from "./ArticleCite";
import rehypeCitations from "./citations";
import { MarkdownTable, useMdPlugins } from "./mdPlugins";
import { citeLabel, gbrainCiteLabel, humanizeGbrainSlug, openGbrainPassage, openRagdocPassage, openZoteroPassage, type PassageRef } from "./passages";
import "./PassageCard.css";

const LONG = 420;
// Un lien de l'agent reste mort dans un extrait : ni carte dans la carte, ni
// fichier à ouvrir. Un article de la bibliothèque, lui, s'ouvre.
const QUOTE_COMPONENTS = { a: ({ children }: any) => <span>{children}</span>, table: MarkdownTable, "article-cite": ArticleCite };

function openPassage(ref: PassageRef) {
  if (ref.kind === "ragdoc") openRagdocPassage(ref);
  else if (ref.kind === "gbrain") openGbrainPassage(ref);
  else openZoteroPassage(ref);
}

const READ = { zotero: "passage.read", gbrain: "passage.open-gbrain", ragdoc: "passage.open-ragdoc" } as const;

export function PassageCard({ refData }: { refData: PassageRef }) {
  const [open, setOpen] = useState(false);
  const plugins = useMdPlugins();
  const rehype = useMemo(() => [rehypeCitations, ...plugins.rehype], [plugins.rehype]);
  const quote = useMemo(() => normalizeMathDelimiters(refData.quote), [refData.quote]);
  const isLong = refData.quote.length > LONG;
  const store = useSyncExternalStore(subscribeEvidencePins, evidencePinsSnapshot);
  const zotero = refData.kind === "zotero" ? refData : null;
  const shown = useIsShown(zotero);
  const page = refData.kind === "gbrain" ? null : refData.page;
  // Le nom court au pied (« Stroeve 2006 »), le long au survol.
  const label = refData.kind === "zotero" ? citeLabel(refData.pdfFile) : gbrainCiteLabel(refData.slug);
  const fullLabel = refData.kind === "zotero" ? refData.pdfFile : humanizeGbrainSlug(refData.slug);
  const pin = refData.kind === "zotero"
    ? isPinned({ pdfKey: refData.pdfKey, page: refData.page ?? undefined, quote: refData.quote })
    : isPinned({ source: refData.kind, gbrainSlug: refData.slug, quote: refData.quote });

  const togglePin = () => {
    const { projectRoot } = store;
    if (!projectRoot) return;
    if (pin) return void wsSend({ type: "unpinPassage", projectRoot, pinId: pin.id });
    const source = refData.kind === "zotero"
      ? { zoteroKey: refData.key, pdfKey: refData.pdfKey, pdfFile: refData.pdfFile, page: refData.page }
      : { source: refData.kind, gbrainSlug: refData.slug, ...(refData.kind === "ragdoc" ? { page: refData.page ?? 0 } : {}) };
    wsSend({ type: "pinPassage", projectRoot, pin: { ...source, quote: refData.quote, citeLabel: label } });
  };

  // Un lien ou un bouton de la carte fait son propre travail, et relâcher une
  // sélection n'est pas un clic.
  const onCard = (event: MouseEvent) => {
    if ((event.target as Element).closest("a, button") || getSelection()?.isCollapsed === false) return;
    openPassage(refData);
  };
  const pinLabel = t(pin ? "passage.unpin" : "passage.pin");
  const source = page ? `${label}, p. ${page}` : label;

  return (
    <div className={cx("passage-card", open && "open", shown && "is-shown")} onClick={onCard}>
      {refData.quote.trim() ? (
        <div className={cx("passage-card-quote", isLong && !open && "is-clamped")}>
          <ReactMarkdown remarkPlugins={plugins.remark} rehypePlugins={rehype} components={QUOTE_COMPONENTS}>
            {quote}
          </ReactMarkdown>
        </div>
      ) : (
        <p className="passage-card-quote is-absent">{t("passage.no-excerpt")}</p>
      )}
      <div className="passage-card-foot">
        <RowButton className="passage-card-source" onClick={() => openPassage(refData)}>
          <span className="evidence-meta-src" title={fullLabel}>{label}</span>
          {page ? <span className="evidence-meta-page">p. {page}</span> : null}
          <span className="passage-card-go"><span>{t(shown ? "passage.shown" : READ[refData.kind])}</span><ArrowRightIcon size={14} /></span>
        </RowButton>
        {isLong && (
          <RowButton className="passage-card-more" aria-expanded={open} onClick={() => setOpen(!open)}>
            {t(open ? "passage.collapse" : "passage.expand")}
          </RowButton>
        )}
        <span className="passage-card-tools">
          <CopyButton text={t("passage.quoted", { quote: refData.quote, source })} label={t("passage.copy")} />
          <Tooltip label={pinLabel}>
            <IconButton size="s" className={cx("passage-card-pin", pin && "is-pinned")} label={pinLabel} aria-pressed={Boolean(pin)} onClick={togglePin}>
              <PinIcon size={14} />
            </IconButton>
          </Tooltip>
        </span>
      </div>
    </div>
  );
}

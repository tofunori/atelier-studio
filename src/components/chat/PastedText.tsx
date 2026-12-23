// Un texte collé, en entier. Il choisit sa lecture d'après son contenu : lignes
// numérotées pour du LaTeX, du Markdown ou du code, paragraphes pour de la prose
// (cf. lib/pasteView). La page du navigateur s'efface sous la fenêtre
// (lib/pageCover).
import { useMemo } from "react";
import { t } from "../../lib/i18n";
import { classifyPaste, pasteMetaLabel } from "../../lib/pasteView";
import { CopyTextButton } from "../ui";
import { DialogSurface } from "../ui/DialogSurface";
import "./PastedText.css";

export default function PastedText({ name, text, onClose }: { name: string; text: string; onClose: () => void }) {
  const content = useMemo(() => classifyPaste(text), [text]);
  return (
    <DialogSurface open size="l" title={name} description={pasteMetaLabel(content)} closeLabel={t("action.close")}
      onOpenChange={(open) => { if (!open) onClose(); }}
      footer={<CopyTextButton variant="primary" text={text} />}>
      {content.mode === "source" ? (
        <ol className="paste-source">
          {content.lines.map((line, index) => (
            <li key={index}>
              <span className="paste-ln" aria-hidden="true">{index + 1}</span>
              <span className="paste-tx">{line}</span>
            </li>
          ))}
        </ol>
      ) : (
        <div className="paste-prose">
          {content.paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
        </div>
      )}
    </DialogSurface>
  );
}

import { quoteEdges, type ParsedAnnotations } from "../../lib/annotations";
import { t } from "../../lib/i18n";

/** Bulle d'un tour annoté (D · Fil, 2026-11-14) : sans numéros, le passage
 *  en petit gris et un trait fin en coude qui descend vers la réplique. Un
 *  passage pris en cours de phrase s'ouvre ou se ferme par « … » (en CSS :
 *  le texte copié reste le passage). */
export function AnnotatedBubble({ parsed }: { parsed: ParsedAnnotations }) {
  return (
    <div className="anno-said">
      <div className="anno-said-block">
        {parsed.items.map((item, i) => {
          const edges = quoteEdges(item.text);
          return (
            <div className="anno-said-item" key={i}>
              <div className="anno-said-quote" title={item.text}>
                <span className={`anno-said-text${edges.open ? " opens" : ""}${edges.close ? " closes" : ""}`}>{item.text}</span>
              </div>
              {item.note
                ? <div className="anno-said-note">{item.note}</div>
                : <div className="anno-said-note is-empty">{t("chat.annotation-mute")}</div>}
            </div>
          );
        })}
      </div>
      {parsed.tail && <div className="anno-said-tail">{parsed.tail}</div>}
    </div>
  );
}

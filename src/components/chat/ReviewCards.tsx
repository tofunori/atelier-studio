// Cartes d'une demande venue d'un document (réponse à un commentaire Word,
// revue un par un), hors de la bulle. Un fichier joint n'en a pas : son nom se
// lit dans le message (MarginNotes.tsx).
// Chargé à la demande (budget d'entrée JS) : turns.tsx le monte en lazy.
import type { ChatFileRef } from "../../lib/ws";
import { t } from "../../lib/i18n";
import "./ChatReview.css";

import { CircleCheckIcon, MessageSquareIcon, PenLineIcon, TriangleAlertIcon } from "lucide-react";
import type { DocxReplyAsk } from "../../lib/docxReplyAsk";
import type { ChatReviewRef } from "../../lib/reviewSession";
import { wordDiff } from "../../lib/wordDiff";

/** Une de ses retouches passée en revue dans le chat (lot 2) : sa phrase,
 *  mots retirés barrés en rouge, ajoutés sur fond vert. */
function EditCard({ review, path, first, where }: { review: ChatReviewRef; path?: string; first: string; where: string }) {
  const flat = (text?: string) => (text || "").replace(/\s+/g, " ").trim();
  const ready = review.ready === true;
  return (
    <div className="review-card" title={path}>
      <div className="review-card-head">
        <PenLineIcon size={12} aria-hidden="true" className="review-card-ic" />
        {first}
        <span className="review-card-meta">{where}</span>
      </div>
      <div className="review-card-edit">
        {wordDiff(flat(review.quote), flat(review.comment)).map(([op, text], index) =>
          op === "-" ? <del key={index}>{text}</del> : op === "+" ? <ins key={index}>{text}</ins> : <span key={index}>{text}</span>)}
      </div>
      <div className={ready ? "review-card-likely" : "review-card-changed"}>
        {ready ? <CircleCheckIcon size={12} aria-hidden="true" /> : <TriangleAlertIcon size={12} aria-hidden="true" />}
        {t(ready ? "chat.review-edit-ready" : "chat.review-edit-changed")}
      </div>
    </div>
  );
}

/** « Proposer » de l'éditeur Word (2026-11-12, variante C « Citation ») :
 *  à qui l'on répond, où, et son commentaire ; ni carte de fichier ni taille.
 *  « Vérifier dans le chat » (2026-11-13) : « Vérifier mon commentaire ». */
function ReplyCard({ reply, path }: { reply: DocxReplyAsk; path?: string }) {
  const first = reply.author.trim().split(/\s+/)[0] || reply.author;
  return (
    <div className="reply-card" title={path}>
      <div className="reply-card-head">
        <MessageSquareIcon className="reply-card-ic" size={12} strokeWidth={1.5} aria-hidden="true" />
        <span>{reply.check ? t("chat.check-ask") : t("chat.reply-ask", { name: first })}</span>
        {reply.where && <span className="reply-card-where">{` · ${reply.where}`}</span>}
      </div>
      <div className="reply-card-comment">{reply.comment}</div>
    </div>
  );
}

/** Commentaire d'un relecteur passé en revue dans le chat (2026-11-12) :
 *  qui, où, son commentaire, ce qu'il commentait et le passage aujourd'hui. */
function ReviewCard({ review, path }: { review: ChatReviewRef; path?: string }) {
  const first = review.author.trim().split(/\s+/)[0] || t("chat.review-reviewer");
  const flat = (text?: string) => (text || "").replace(/\s+/g, " ").trim();
  const quote = flat(review.quote);
  const now = flat(review.now);
  const clip = (text: string) => (text.length > 320 ? `${text.slice(0, 319)}…` : text);
  const where = [t("chat.review-position", { n: review.n, total: review.total }),
    review.line ? t("chat.review-line", { n: review.line }) : null].filter(Boolean).join(" · ");
  if (review.edit) return <EditCard review={review} path={path} first={first} where={where} />;
  return (
    <div className="review-card" title={path}>
      <div className="review-card-head">
        <span className="review-card-ring">{review.n}</span>
        {first}
        <span className="review-card-meta">{where}</span>
      </div>
      <div className="review-card-comment">{review.comment}</div>
      {review.note && <div className="review-card-note">{review.note}</div>}
      {(quote || now) && (
        <div className="review-card-quote">
          {quote && quote !== now && <><span>{t("chat.review-was")}</span><code>{clip(quote)}</code></>}
          {now && <><span>{t("chat.review-now")}</span><code>{clip(now)}</code></>}
        </div>
      )}
      {review.likely && (
        <div className="review-card-likely"><CircleCheckIcon size={12} aria-hidden="true" />{t("chat.review-likely")}</div>
      )}
    </div>
  );
}

/** Ce qu'une page de document demande de regarder : un commentaire, une
 *  retouche ou une réponse à écrire. */
export function ReviewCards({ items }: { items: ChatFileRef[] }) {
  return (
    <div className="review-cards">
      {items.map((ref) => ref.reply
        ? <ReplyCard key={`reply:${ref.path ?? ref.name}`} reply={ref.reply} path={ref.path} />
        : ref.review && <ReviewCard key={`review:${ref.path ?? ""}:${ref.review.n}`} review={ref.review} path={ref.path} />)}
    </div>
  );
}

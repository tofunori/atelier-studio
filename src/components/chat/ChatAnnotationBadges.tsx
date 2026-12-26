import type { RefObject } from "react";
import { createPortal } from "react-dom";
import { useChatHighlights } from "./useChatHighlights";
import type { Mark } from "../../lib/annotations";
import { t } from "../../lib/i18n";
import { RowButton } from "../ui";

/** Row-local coordinates keep badges in the browser's native scroll layer. */
export function ChatAnnotationBadges({ hostRef, marks, revision, onOpen }: {
  hostRef: RefObject<HTMLDivElement | null>;
  marks: Mark[];
  revision: unknown;
  onOpen: (draft: { x: number; y: number; text: string; note: string }) => void;
}) {
  const badges = useChatHighlights(hostRef, marks, revision);
  return badges.map(badge => createPortal(
    <RowButton className="anno-badge atelier-annotation-number"
      style={{ left: badge.x, top: badge.y }} title={badge.mark.note || t("chat.annotation-no-note")}
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        onOpen({ x: rect.left, y: rect.bottom, text: badge.mark.text, note: badge.mark.note ?? "" });
      }}>{badge.n}</RowButton>, badge.row, badge.mark.text,
  ));
}

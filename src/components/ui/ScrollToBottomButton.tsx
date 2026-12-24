import type { ReactNode } from "react";
import { ArrowDownIcon } from "../icons";

/** « Aller en bas ». Pendant une réponse, `signal` (les grains du chat) dit
 * devant la flèche qu'elle s'écrit encore. */
export function ScrollToBottomButton({
  label,
  show,
  signal,
  onClick,
}: {
  label: string;
  show: boolean;
  signal?: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`ui-scroll-to-bottom${show ? " is-visible" : ""}`}
      data-active={show}
      title={label}
      aria-label={label}
      aria-hidden={!show}
      tabIndex={show ? 0 : -1}
      onClick={show ? onClick : undefined}
    >
      {signal}
      <ArrowDownIcon />
    </button>
  );
}

import { forwardRef, type ButtonHTMLAttributes } from "react";
import { InboxIcon } from "lucide-react";
import { t } from "../../lib/i18n";
import { RowButton } from "../ui/RowButton";

/** Rangée « À traiter ». Aussi montrée seule le temps que la boîte charge. */
export const InboxRow = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { count?: number; waiting?: boolean }
>(function InboxRow({ count = 0, waiting, ...rest }, ref) {
  return (
    <RowButton {...rest} ref={ref} className="side-row">
      <span className="side-ico" aria-hidden="true">
        <InboxIcon size={16} />
        {count > 0 && <span className="side-badge">{count > 9 ? "9+" : count}</span>}
      </span>
      <span className="side-label">{t("sidebar.to-review")}</span>
      {count > 0 && <span className="side-end side-count" data-waiting={waiting || undefined} aria-hidden="true">{count > 99 ? "99+" : count}</span>}
    </RowButton>
  );
});

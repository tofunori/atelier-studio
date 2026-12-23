// Les rangées d'un formulaire en fenêtre : le mot à gauche, le réglage à
// droite, comme dans les Réglages. `htmlFor` relie le mot à son champ ; une
// liste ou un choix se nomme par son propre `ariaLabel`.
import type { ReactNode } from "react";
import { cx } from "./internal";
import "./FormRow.css";

export function FormRows({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("form-rows", className)}>{children}</div>;
}

export function FormRow({ label, hint, htmlFor, className, children }: {
  label: ReactNode;
  /** une phrase sous le mot, quand il ne suffit pas */
  hint?: ReactNode;
  htmlFor?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cx("form-row", className)}>
      <div className="form-row-text">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
        {hint != null && <small>{hint}</small>}
      </div>
      <div className="form-row-ctl">{children}</div>
    </div>
  );
}

/** Un champ sur toute la largeur, son mot au-dessus. */
export function FormField({ label, htmlFor, className, children }: {
  label: ReactNode;
  htmlFor: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cx("form-field", className)}>
      <label htmlFor={htmlFor}>{label}</label>
      {children}
    </div>
  );
}

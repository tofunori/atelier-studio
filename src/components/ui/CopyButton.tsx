// CopyButton — copier, partout pareil : une coche prend la place de l'icône le
// temps de dire que c'est fait, l'infobulle le dit aussi. CopyTextButton fait de
// même avec un mot, sans que le bouton change de largeur.
import { CheckIcon, CopyIcon } from "lucide-react";
import { t } from "../../lib/i18n";
import { Button, type ButtonProps } from "./Button";
import { IconButton } from "./IconButton";
import { cx } from "./internal";
import { useCopy } from "./useCopy";

export function CopyButton({ text, label, size = "s", disabled, className }: {
  text: string;
  /** Ce que l'on copie, quand « Copier » ne le dit pas assez. */
  label?: string;
  size?: "s" | "m";
  disabled?: boolean;
  className?: string;
}) {
  const { copied, copy } = useCopy();
  const name = copied ? t("action.copy-done") : label ?? t("action.copy");
  const icon = size === "m" ? 16 : 14;
  return (
    <IconButton size={size} label={name} title={name} disabled={disabled} onClick={() => copy(text)}
      className={cx(className, copied && "is-confirmed")}>
      {copied ? <CheckIcon size={icon} /> : <CopyIcon size={icon} />}
    </IconButton>
  );
}

export function CopyTextButton({ text, label, ...button }: {
  text: string;
  label?: string;
} & Omit<ButtonProps, "onClick" | "children">) {
  const { copied, copy } = useCopy();
  // les deux mots occupent la même case : le plus long donne la largeur
  const word = (shown: boolean, content: string) => (
    <span aria-hidden={!shown || undefined} style={shown ? undefined : { visibility: "hidden" }}>{content}</span>
  );
  return (
    <Button {...button} onClick={() => copy(text)}>
      <span className="ui-copy-words">
        {word(!copied, label ?? t("action.copy"))}
        {word(copied, t("action.copy-done"))}
      </span>
    </Button>
  );
}

// Ce qu'on relit avant d'ajouter un document à Ragdoc : sa notice, le nom qu'il
// y portera, son texte. La fenêtre d'import, l'espace Ragdoc et l'envoi d'une
// source de la base montrent les mêmes pièces.
import { useId, type ReactNode } from "react";
import type { ArticleMetaPayload } from "../../lib/articleImports";
import { formatNumber } from "../../lib/formatNumber";
import { t, type I18nKey } from "../../lib/i18n";
import { cn } from "../../lib/utils";
import { Input } from "../shadcn/input";
import { FormField } from "../ui/FormRow";
import { ArticleText } from "./ArticleText";
import "./ArticleReview.css";

const FIELDS = [
  ["title", "article.meta-title"],
  ["authors", "article.meta-authors"],
  ["journal", "article.meta-journal"],
  ["year", "article.meta-year"],
  ["doi", "article.meta-doi"],
] as const satisfies readonly (readonly [keyof ArticleMetaPayload, I18nKey])[];

/** La notice, à corriger sur place. */
export function ArticleFields({ meta, className, onChange }: {
  meta: ArticleMetaPayload;
  className?: string;
  onChange: (meta: ArticleMetaPayload) => void;
}) {
  const id = useId();
  return (
    <div className={cn("article-fields", className)} role="group" aria-label={t("article.record")}>
      {FIELDS.map(([key, label]) => (
        <FormField key={key} className={`article-field-${key}`} label={t(label)} htmlFor={`${id}-${key}`}>
          <Input
            id={`${id}-${key}`}
            value={String(meta[key] ?? "")}
            onChange={(event) => onChange({ ...meta, [key]: event.target.value })}
          />
        </FormField>
      ))}
    </div>
  );
}

/** Le nom du document dans Ragdoc : Ragdoc le donne, on ne le change pas. */
export function ArticleTarget({ slug }: { slug: string }) {
  return (
    <p className="article-target">
      <span>{t("article.slug")}</span>
      <code title={slug}>{slug}</code>
    </p>
  );
}

/** Le texte, dans le flux de la fenêtre. `chars` est la longueur du tout ; ce
 *  qui donne la suite, quand il y en a une, se pose à la fin. */
export function ArticleExcerpt({ text, chars, children }: { text: string; chars?: number; children?: ReactNode }) {
  return (
    <section className="article-excerpt">
      <header>
        <h3>{t("article.text")}</h3>
        {!!chars && <span>{t("article.chars", { n: formatNumber(chars) })}</span>}
      </header>
      <ArticleText text={text} />
      {children}
    </section>
  );
}

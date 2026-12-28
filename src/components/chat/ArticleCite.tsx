// Un article nommé dans une phrase : ses noms sont un lien, une fiche le
// présente au survol, un clic l'ouvre dans la Bibliothèque.
import { Children, type ReactNode } from "react";
import { useCitedArticle, type CitedArticle } from "../../lib/citedArticles";
import { t } from "../../lib/i18n";
import { Tooltip } from "../ui/Tooltip";
import { articleHref, articleRef, openZoteroPassage, zoteroPassageTitle, type ZoteroPassageRef } from "./passages";
import "./ArticleCite.css";

const AUTHORS = 4;

function authorsText(authors: string[]): string {
  const more = authors.length - AUTHORS;
  // Jamais « et 1 autre » : autant l'écrire.
  return more > 1 ? authors.slice(0, AUTHORS).join(", ") + t("passage.more-authors", { count: more }) : authors.join(", ");
}

function Card({ article: { title, authors, source, year }, passage }: { article: CitedArticle; passage: ZoteroPassageRef }) {
  const place = passage.section ? `§ ${passage.section}` : passage.page ? `p. ${passage.page}` : "";
  return (
    <>
      <b>{title.replace(/<[^>]*>/g, "")}</b>
      {authors.length > 0 && <span>{authorsText(authors)}</span>}
      <span>{[source, year, place].filter(Boolean).join(" · ")}</span>
    </>
  );
}

/** Le lien de l'agent, qui porte déjà la clé de l'article. */
export function ArticleLink({ passage, children }: { passage: ZoteroPassageRef; children: ReactNode }) {
  const article = useCitedArticle(passage.key);
  return (
    <Tooltip placement="bottom-start" contentClassName={article ? "article-note" : undefined}
      label={article ? <Card article={article} passage={passage} /> : zoteroPassageTitle(passage)}>
      <a className="zotero-passage-ref" href={articleHref(passage.key)}
        onClick={(event) => { event.preventDefault(); openZoteroPassage(passage); }}>
        {children}
      </a>
    </Tooltip>
  );
}

/** « Solberg (2022) » écrit sans lien : un lien si la bibliothèque a l'article,
 *  sinon le texte tel quel. `lead` : le mot d'avant, parfois du même nom, que
 *  portent les `before` premiers enfants. */
export function ArticleCite({ cite, lead, before, children }: { cite: string; lead: string; before: number; children?: ReactNode }) {
  const said = (text: string) => text.replace(/\s+/g, " ");
  const whole = useCitedArticle(lead && said(lead + cite));
  const alone = useCitedArticle(said(cite));
  if (whole) return <ArticleLink passage={articleRef(whole.key)}>{children}</ArticleLink>;
  if (!alone) return children;
  const words = Children.toArray(children);
  return <>{words.slice(0, before)}<ArticleLink passage={articleRef(alone.key)}>{words.slice(before)}</ArticleLink></>;
}

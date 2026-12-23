// Le texte d'un article converti : formules, et tableaux que MinerU rend en
// HTML. Le lecteur d'une source et la révision d'un import l'affichent pareil.
import { memo, useMemo, type Ref } from "react";
import ReactMarkdown from "react-markdown";
import { normalizeMathDelimiters } from "../../lib/markdown";
import { mineruTablesToMarkdown } from "../../lib/mineruTables";
import { MD_COMPONENTS, useMdPlugins } from "./md";
import "./ArticleText.css";

// Mémorisé : chercher dans la page ou en ouvrir le plan ne doit pas refaire
// l'analyse d'un article entier.
const ArticleMarkdown = memo(function ArticleMarkdown({ text }: { text: string }) {
  const plugins = useMdPlugins();
  const source = useMemo(() => normalizeMathDelimiters(mineruTablesToMarkdown(text)), [text]);
  return (
    <ReactMarkdown remarkPlugins={plugins.remark} rehypePlugins={plugins.rehype} components={MD_COMPONENTS as never}>
      {source}
    </ReactMarkdown>
  );
});

/** L'article mis en forme. */
export function ArticleText({ text, ref }: { text: string; ref?: Ref<HTMLDivElement> }) {
  return <div className="article-text msg typeset" ref={ref}><ArticleMarkdown text={text} /></div>;
}

/** Le même, tel que la conversion l'a écrit. */
export function ArticleSource({ text, ref }: { text: string; ref?: Ref<HTMLPreElement> }) {
  return <pre className="article-source" ref={ref}>{text}</pre>;
}

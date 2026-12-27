// Pipeline markdown du chat (plan 015, slice 4 ; plan 066, L1) : liens
// fichier:ligne, coloration hljs, blocs code (streaming ou non), Mermaid,
// KaTeX, découpage en blocs mémoïsés + réparation du bloc de queue pendant
// le streaming (MdBody/MdBlock).
import { lazy, memo, Suspense, useContext, useMemo } from "react";
import ReactMarkdown from "react-markdown";
import { useLocalImage } from "../../hooks/useLocalImage";
import { pictureName } from "../../lib/pictures";
import { FigureGalleryBar } from "../FigureGalleryBar";
import { PictureButton } from "../Pictures";
import { MdLinkContext, MdThreadContext } from "./mdThread";
import { useStreamingHighlight } from "./useStreamingHighlight";
import { remarkStreamingBlocks } from "./streamingBlocks";
// `lib/core` + enregistrement EXPLICITE, jamais `lib/common` : common tire
// 36 langages (375 Ko de source, 13 % de l'entrée) pour la quinzaine
// réellement écrite ici — l'entrée crevait son budget de 950 Ko. La liste
// est verrouillée par md.languages.test.ts ; y ajouter un langage est un
// choix conscient, pas un effet de bord d'import.
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import ini from "highlight.js/lib/languages/ini";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import julia from "highlight.js/lib/languages/julia";
import latex from "highlight.js/lib/languages/latex";
import markdown from "highlight.js/lib/languages/markdown";
import plaintext from "highlight.js/lib/languages/plaintext";
import python from "highlight.js/lib/languages/python";
import pythonRepl from "highlight.js/lib/languages/python-repl";
import r from "highlight.js/lib/languages/r";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { t } from "../../lib/i18n";
import { LruCache } from "../../lib/lruCache";
import { hardenPartialMarkdown, normalizeMathDelimiters } from "../../lib/markdown";
import { splitInsightBlocks } from "../../lib/insightBlocks";
import rehypeWordFade from "../../lib/rehypeWordFade";
import { prefersReducedMotion } from "../../lib/motion";
import { fadeStart, fadingWords } from "./wordFade";
import { MermaidBlock } from "../MermaidBlock";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CopyButton, RowButton } from "../ui";
import { PassageCard } from "./PassageCard";
import { fileRefFromLink } from "./fileRefLink";
import { parseZoteroPassageRef, zoteroPassageTitle, openZoteroPassage, type PassageRef, parseRagdocPassageRef, openRagdocPassage, parseGbrainPassageRef, openGbrainPassage } from "./passages";
export * from "./passages";
import { BASE_PLUGINS, MarkdownTable, streamingMath, useMdPlugins, usesDefaultMarkdown } from "./mdPlugins";
export { useMdPlugins } from "./mdPlugins";

import { ArrowUpIcon, BookIcon, FileIcon, FileTextIcon, WaypointsIcon } from "lucide-react";
for (const [nom, def] of [
  ["bash", bash], ["css", css], ["diff", diff], ["ini", ini],
  ["javascript", javascript], ["json", json], ["julia", julia], ["latex", latex],
  ["markdown", markdown], ["plaintext", plaintext], ["python", python],
  ["python-repl", pythonRepl], ["r", r], ["rust", rust], ["sql", sql],
  ["typescript", typescript], ["xml", xml], ["yaml", yaml],
] as const) hljs.registerLanguage(nom, def);

export const FILE_REF = /^[\w~./-]*[\w-]\.(tex|py|jl|md|r|bib|json|toml|yaml|yml|sh|js|ts|tsx|jsx|css|html|txt|csv|sql|rs|mjs|ipynb|png|pdf|svg|docx)(:\d+(?:-\d+)?)?$/i;

export type OpenFileRefOptions = {
  diff?: boolean;
  baseSha?: string | null;
  page?: number | null;
};

export function openFileRef(ref: string, options: OpenFileRefOptions = {}) {
  const m = /^(.+?)(?::(\d+(?:-\d+)?))?$/.exec(ref.trim());
  if (!m) return;
  window.dispatchEvent(new CustomEvent("chat-open-file", {
    detail: {
      rel: m[1],
      line: m[2] ?? null,
      diff: options.diff === true,
      baseSha: options.baseSha ?? null,
      page: options.page ?? null,
    },
  }));
}

/** Certains liens PDF portent la page cible dans leur libellé plutôt que dans
 * le href (par exemple « Voir le PDF, page 6 »). Conserver cette intention
 * utile quand le fichier s'ouvre dans le lecteur intégré d'Atelier. */
export function pdfPageFromLink(label: string, ref: string): number | null {
  if (!/\.pdf$/i.test(ref)) return null;
  const match = /\bpage\s+(\d{1,6})\b/i.exec(label);
  if (!match) return null;
  const page = Number(match[1]);
  return Number.isInteger(page) && page >= 1 && page <= 100_000 ? page : null;
}

// Carte passage (tâche 5) : un paragraphe dont l'UNIQUE enfant significatif
// est un lien passage se rend en carte repliable plutôt qu'en <p> + pilule
// inline. `children` ici sont les descripteurs React NON ENCORE rendus que
// react-markdown passe au composant `p` (react/jsx-runtime crée l'élément
// mais n'appelle `a()` que plus tard, pendant le rendu de `p`) : `.props.href`
// porte donc encore le href original du lien, avant toute transformation par
// MD_COMPONENTS.a. Espaces (texte blanc) tolérés autour du lien.
export function lonePassageRef(children: any): PassageRef | null {
  const list = Array.isArray(children) ? children : [children];
  const meaningful = list.filter((child) => {
    if (child == null || child === false) return false;
    if (typeof child === "string" || typeof child === "number") return String(child).trim() !== "";
    return true;
  });
  if (meaningful.length !== 1) return null;
  const only = meaningful[0];
  if (typeof only !== "object" || !only.props) return null;
  const href = only.props.href;
  if (typeof href !== "string") return null;
  return parseZoteroPassageRef(href) ?? parseRagdocPassageRef(href) ?? parseGbrainPassageRef(href);
}

// Citation en écho (2026-10-09) : une carte passage affiche déjà sa phrase ;
// l'agent la recopie souvent juste dessous en `>` ou en italique. Le bloc qui
// suit un lien passage seul et répète sa citation est retiré du texte, avant
// le découpage en blocs (la carte et l'écho tombent dans deux MdBlock). En
// streaming, un écho encore partiel en queue de texte est retiré aussi.
const LONE_PASSAGE_LINE = /^\s*\[[^\n]*\]\((#atelier-(?:zotero|gbrain|ragdoc)-passage\?.*)\)\s*$/;
const echoNorm = (text: string) => text.replace(/[*_`]/g, "")
  .replace(/^[\s«“"„]+|[\s»”"]+$/g, "").replace(/\s+/g, " ").trim();

export function dropEchoedPassageQuotes(text: string, streaming = false): string {
  if (!text.includes("-passage?")) return text;
  const lines = text.split("\n");
  const out: string[] = [];
  let fence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    out.push(line);
    const href = fence ? null : LONE_PASSAGE_LINE.exec(line)?.[1];
    const ref = href ? parseZoteroPassageRef(href) ?? parseRagdocPassageRef(href) ?? parseGbrainPassageRef(href) : null;
    const quote = ref ? echoNorm(ref.quote) : "";
    if (!quote) continue;
    let start = i + 1;
    while (start < lines.length && !lines[start].trim()) start += 1;
    let end = start;
    while (end < lines.length && lines[end].trim()) end += 1;
    if (start === end) continue;
    const block = lines.slice(start, end);
    const quoted = block.every((l) => /^\s*>/.test(l));
    const echo = echoNorm(block.map((l) => quoted ? l.replace(/^\s*>\s?/, "") : l).join(" "));
    const atTail = streaming && end === lines.length;
    if (echo && (echo === quote || (atTail && quote.startsWith(echo)))) i = end - 1;
  }
  return out.join("\n");
}

// texte complet des enfants markdown (string, tableau, éléments imbriqués)
export function mdText(children: any): string {
  if (children == null) return "";
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(mdText).join("");
  if (typeof children === "object" && children.props) return mdText(children.props.children);
  return "";
}

export const LANG_ALIAS: Record<string, string> = {
  bib: "latex",
  cjs: "javascript",
  console: "bash",
  jl: "julia",
  js: "javascript",
  jsx: "javascript",
  md: "markdown",
  mjs: "javascript",
  py: "python",
  rb: "ruby",
  rs: "rust",
  sh: "bash",
  shell: "bash",
  sty: "latex",
  tex: "latex",
  ts: "typescript",
  tsx: "typescript",
  yml: "yaml",
  zsh: "bash",
};

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// puce ("- "/"* "/"+ ") ou item numéroté ("1. "/"1) ") en tête de ligne —
// sert à repérer une liste "lâche" (items séparés par une ligne vide) pour
// ne jamais la couper en deux <ul>/<ol> distincts (plan 066, L1).
const LIST_MARKER_RE = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/;
const LIST_LINE_RE = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/m;
// ligne indentée : suite d'un item de liste (paragraphe, bloc de code, sous-
// liste) après une ligne vide.
const INDENTED_RE = /^[ \t]+\S/;
// définition de note de bas de page (`[^1]: …`) : l'appel et la note doivent
// être dans le MÊME parse, sinon l'appel reste « [^1] » et la note disparaît.
const FOOTNOTE_DEF_RE = /^\[\^[^\]\s]+\]:/m;

/**
 * Découpe un message markdown en blocs sur les frontières `\n\n+`, sans
 * jamais couper à l'intérieur d'une fence ``` ouverte (le contenu — y
 * compris ses propres lignes vides — reste dans le bloc courant tant que la
 * fence n'est pas refermée ; si elle ne se referme jamais — streaming en
 * cours —, tout le reste du texte reste dans le dernier bloc). Une liste
 * lâche (items séparés par une ligne vide) n'est pas coupée non plus : la
 * numérotation/le regroupement `<ul>`/`<ol>` doit rester continu — ni un
 * item à plusieurs paragraphes (suite indentée, bloc de code indenté), qui
 * sinon sortait de la liste et relançait la numérotation. Un message qui
 * porte des notes de bas de page reste d'un seul bloc.
 *
 * Sert de base au rendu par blocs mémoïsés (`MdBlock` ci-dessous) : seul le
 * DERNIER bloc change de contenu pendant le streaming, les précédents
 * gardent une identité de texte stable d'un chunk à l'autre.
 */
export function splitMarkdownBlocks(markdown: string): string[] {
  if (!markdown) return [];
  if (!markdown.includes("\n\n") || FOOTNOTE_DEF_RE.test(markdown)) return [markdown];
  const blocks: string[] = [];
  let blockStart = 0;
  let fenceOpen = false;
  // Dans une longue réponse, seules les clôtures de code et les lignes
  // vides peuvent changer le découpage des paragraphes déjà affichés.
  const edges = /```|\n{2,}/g;
  for (let edge = edges.exec(markdown); edge; edge = edges.exec(markdown)) {
    if (edge[0] === "```") {
      fenceOpen = !fenceOpen;
      continue;
    }
    if (fenceOpen) continue;
    const before = markdown.slice(blockStart, edge.index);
    const j = edges.lastIndex;
    const nextNewline = markdown.indexOf("\n", j);
    const after = markdown.slice(j, nextNewline === -1 ? markdown.length : nextNewline);
    // Deux items d'une liste lâche ou la suite indentée d'un item.
    if ((INDENTED_RE.test(after) || LIST_MARKER_RE.test(after)) && LIST_LINE_RE.test(before)) continue;
    blocks.push(before);
    blockStart = j;
  }
  const last = markdown.slice(blockStart);
  if (last.length > 0) blocks.push(last);
  return blocks;
}

// cache module-level borné (~300 entrées, éviction LRU) : chaque event ajouté
// re-rend toute la liste des messages, donc sans cache tous les blocs de code
// de l'historique seraient recolorés à chaque token reçu (O(n²) sur les
// longues réponses). Clé = `${lang} ${raw}`.
export const highlightCache = new LruCache<string>(300);

/** Post-passe LaTeX : la grammaire hljs ne balise que les commandes
 * (hljs-keyword), les délimiteurs math (hljs-built_in) et les commentaires
 * (hljs-comment). Les accolades et les noms d'environnements sortent en texte
 * nu — on les balise ici pour retrouver la palette de l'éditeur LaTeX
 * (accolades or, environnements turquoise ; gallery/assets/latex_studio.css).
 * On ne touche qu'au texte de profondeur 0 : ce qui est déjà dans un span hljs
 * garde sa couleur, et aucune balise ne peut atterrir dans un attribut. */
export function decorateLatex(html: string): string {
  const parts = html.split(/(<[^>]*>)/);
  let depth = 0;
  let spanText = "";
  let envPending = false;
  let out = "";
  for (const part of parts) {
    if (part === "") continue;
    if (part.startsWith("<")) {
      if (/^<span\b/i.test(part)) {
        if (depth === 0) spanText = "";
        depth += 1;
      } else if (/^<\/span>/i.test(part)) {
        depth = Math.max(0, depth - 1);
        // \begin / \end : le nom d'environnement est dans le segment suivant
        if (depth === 0) envPending = /^\\(begin|end)\*?$/.test(spanText.trim());
      }
      out += part;
      continue;
    }
    if (depth > 0) {
      spanText += part;
      out += part;
      continue;
    }
    let rest = part;
    if (envPending) {
      const env = /^\{([A-Za-z][\w*]*)\}/.exec(rest);
      if (env) {
        out += `<span class="hljs-tex-brace">{</span><span class="hljs-tex-env">${env[1]}</span><span class="hljs-tex-brace">}</span>`;
        rest = rest.slice(env[0].length);
      }
    }
    out += rest.replace(/[{}[\]]/g, (c) => `<span class="hljs-tex-brace">${c}</span>`);
    if (part.trim().length > 0) envPending = false;
  }
  return out;
}

export function highlightCode(raw: string, lang: string, opts?: { transient?: boolean }): string {
  const key = `${lang} ${raw}`;
  const cached = highlightCache.get(key);
  if (cached !== undefined) return cached;

  const normalized = LANG_ALIAS[lang.toLowerCase()] ?? lang.toLowerCase();
  let result: string;
  try {
    if (normalized && hljs.getLanguage(normalized)) {
      result = hljs.highlight(raw, { language: normalized, ignoreIllegals: true }).value;
    } else {
      result = hljs.highlightAuto(raw).value;
    }
    if (hljs.getLanguage(normalized)?.name === "LaTeX") result = decorateLatex(result);
  } catch {
    result = escapeHtml(raw);
  }
  // un bloc en cours de stream produit une clé NEUVE par frame (le raw
  // grossit à chaque token) : l'insérer évincerait le cache de l'historique
  // (LRU 300) pour des entrées mortes dès la frame suivante.
  if (!opts?.transient) highlightCache.set(key, result);
  return result;
}

/** Langage explicitement résolu par hljs — pour éviter highlightAuto (le seul
 * chemin réellement coûteux) sur du code encore en cours de streaming. */
export function hasRegisteredLanguage(lang: string): boolean {
  const normalized = LANG_ALIAS[lang.toLowerCase()] ?? lang.toLowerCase();
  return Boolean(normalized && hljs.getLanguage(normalized));
}

// chrome commun (barre, langue, bouton copie) partagé par la variante colorée
// et la variante streaming — seule la politique de coloration diffère :
// allowAuto=false colore quand même les langages explicites (```python…),
// il n'exclut que la détection automatique sur les blocs sans langue.
export function renderCodeBlock(props: any, allowAuto: boolean, transient = false) {
  const child = props.children?.props ?? {};
  const lang = /language-([\w-]+)/.exec(String(child.className ?? ""))?.[1] ?? "";
  const raw = mdText(child.children);
  const label = lang || "text";
  const languageClass = label.replace(/[^\w-]/g, "");
  const canHighlight = allowAuto || hasRegisteredLanguage(lang);
  const sampled = useStreamingHighlight(raw, lang, transient && canHighlight);
  // Le préfixe peut contenir des milliers de nœuds. Conserver le même HTML
  // entre deux colorations et laisser React écrire le reste en texte seul.
  const colored = useMemo(() => canHighlight
    ? { __html: highlightCode(sampled, lang, { transient }) }
    : undefined, [sampled, lang, transient, canHighlight]);
  return (
    <div className="codeblock not-typeset">
      <div className="codeblock-bar">
        <span className="codeblock-lang">{label}</span>
        <CopyButton text={raw} />
      </div>
      <pre>
        {transient || !colored ? (
          <code className={`hljs language-${languageClass}`}>
            {colored && <span dangerouslySetInnerHTML={colored} />}
            {colored ? raw.slice(sampled.length) : raw}
          </code>
        ) : <code className={`hljs language-${languageClass}`} dangerouslySetInnerHTML={colored} />}
      </pre>
    </div>
  );
}

export function MarkdownCodeBlock(props: any) {
  return renderCodeBlock(props, true);
}

// variante streaming : même chrome, coloration dès le stream quand la fence
// porte un langage connu (le cas de loin le plus courant) — plus de « flash »
// gris→couleur en fin de tour. Seul highlightAuto reste réservé au rendu final.
// transient=true : le bloc en cours de streaming grossit à chaque frame (clé
// `lang+raw` neuve à chaque token) — ne PAS insérer dans le cache LRU, sinon
// chaque frame évincerait une entrée de l'historique pour une clé déjà morte
// à la frame suivante. Une fois le tour terminé, le rendu bascule sur
// MD_COMPONENTS (non transient) et la coloration finale se met en cache.
export function MarkdownCodeBlockStreaming(props: any) {
  return renderCodeBlock(props, false, true);
}

export function diffLineClass(line: string): string {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+") && !line.startsWith("+++")) return "add";
  if (line.startsWith("-") && !line.startsWith("---")) return "del";
  return "";
}

// Passage révisé ```revision : diff mot à mot, chargé au premier bloc.
const RevisionBlock = lazy(() => import("./RevisionBlock"));

export function PreBlock(props: any) {
  const child = props.children?.props ?? {};
  const lang = /language-([\w-]+)/.exec(String(child.className ?? ""))?.[1] ?? "";
  if (lang === "mermaid") {
    return <MermaidBlock source={mdText(child.children)} highlight={highlightCode} />;
  }
  if (lang === "revision") {
    // ```revision revCK.docx · p. 20 : la suite de la ligne d'ouverture
    // (meta du bloc) dit où vit le passage.
    const where = typeof child.node?.data?.meta === "string" ? child.node.data.meta : undefined;
    return <Suspense fallback={<MarkdownCodeBlock {...props} />}><RevisionBlock source={mdText(child.children)} where={where} /></Suspense>;
  }
  return <MarkdownCodeBlock {...props} />;
}

/** Image d'un texte : elle s'agrandit d'un clic. Un chemin local est un fichier
 *  du disque, pas une route de tauri://localhost ; dans un chat, il s'ouvre ou
 *  s'enregistre dans la galerie. */
export function MarkdownImage({ src = "", alt, title }: { src?: string; alt?: string; title?: string }) {
  const threadId = useContext(MdThreadContext);
  const linked = useContext(MdLinkContext);
  const local = src.startsWith("/") && !src.startsWith("//");
  const { url, failed, broken } = useLocalImage(local ? src : null, local ? null : src);
  if (!src) return null;
  const name = alt || pictureName(src);
  if (failed) return <span className="md-image-note">{t("chat.image-unavailable", { name })}</span>;
  if (!url) return <span className="md-image-note" role="status">{t("chat.image-loading")}</span>;
  const image = <img className="md-inline-image" src={url} alt={alt || ""} title={title} onError={broken} />;
  if (linked) return image;
  return (
    <span className="md-figure">
      <PictureButton picture={local ? { name, path: src } : { name, src }}>{image}</PictureButton>
      {local && threadId ? <FigureGalleryBar path={src} threadId={threadId} /> : null}
    </span>
  );
}

// Pastille « cellule N » : vérification et popover chargés à la première citation.
const CellCite = lazy(() => import("./CellCite"));
// `[cellule N](atelier-cell:N)` de l'agent : le markdown écarte les schémas
// inconnus, le lien devient donc interne (#atelier-cell:N).
const CELL_HREF = "#atelier-cell:";
const linkKernelCells = (text: string) => (text.includes("](atelier-cell:") ? text.split("](atelier-cell:").join("](#atelier-cell:") : text);

// composants markdown : liens externes stylés + réfs fichier:ligne cliquables
export const MD_COMPONENTS = {
  img: MarkdownImage,
  pre: PreBlock,
  table: MarkdownTable,
  p: (props: any) => {
    const ref = lonePassageRef(props.children);
    return ref ? <PassageCard refData={ref} /> : <p>{props.children}</p>;
  },
  a: (props: any) => {
    const label = mdText(props.children);
    const href = String(props.href ?? "");
    // Citation de la base de connaissances (plan 052) : pilule discrète avec
    // le titre réel — clic → surface Connaissances.
    if (href.startsWith("#atelier-kb-src?")) {
      const citeParams = new URLSearchParams(href.slice("#atelier-kb-src?".length));
      return (
        <RowButton
          className="kb-cite"
          title={label}
          onClick={() => window.dispatchEvent(new CustomEvent("kb-cite-open", {
            detail: { id: citeParams.get("id"), loc: citeParams.get("loc") },
          }))}
        >
          <BookIcon size={12} />
          {label}
        </RowButton>
      );
    }
    // Chiffre cité depuis une cellule du noyau Python : vérifié dans sa sortie.
    if (href.startsWith(CELL_HREF)) return (
      <Suspense fallback={label}>
        <CellCite cell={Number(href.slice(CELL_HREF.length))} label={label} />
      </Suspense>
    );
    const passage = parseZoteroPassageRef(href);
    if (passage)
      return (
        <RowButton className="file-ref zotero-passage-ref" onClick={() => openZoteroPassage(passage)} title={zoteroPassageTitle(passage)}>
          <FileTextIcon size={12} />
          {label}
        </RowButton>
      );
    const ragdocPassage = parseRagdocPassageRef(href);
    if (ragdocPassage) return <RowButton className="file-ref" onClick={() => openRagdocPassage(ragdocPassage)} title={t("passage.open-ragdoc")}>{label}</RowButton>;
    const gbrainPassage = parseGbrainPassageRef(href);
    if (gbrainPassage)
      return (
        <RowButton className="file-ref gbrain-passage-ref" onClick={() => openGbrainPassage(gbrainPassage)} title={t("passage.open-gbrain")}>
          <WaypointsIcon size={12} />
          {label}
        </RowButton>
      );
    const ref = fileRefFromLink(label, href, FILE_REF);
    if (ref)
      return (
        <RowButton className="file-ref" onClick={() => openFileRef(ref, { page: pdfPageFromLink(label, ref) })} title={t("action.open-file", { ref })}>
          <FileIcon size={12} />
          {label}
        </RowButton>
      );
    // Notes de bas de page (remark-gfm) : appel ⇄ note DANS le message —
    // les id se répètent d'un message à l'autre, la recherche reste locale.
    if (href.startsWith("#user-content-")) {
      const backref = props.node?.properties?.dataFootnoteBackref != null;
      return (
        <a
          className={backref ? "md-footnote-back" : "md-footnote-ref"}
          href={href}
          aria-label={backref ? t("chat.footnote-back") : undefined}
          aria-describedby={props["aria-describedby"]}
          id={props.id}
          onClick={(e) => {
            e.preventDefault();
            const scope = e.currentTarget.closest(".chat-md, .msg") ?? document;
            scope.querySelector(`[id="${CSS.escape(href.slice(1))}"]`)?.scrollIntoView({ block: "nearest" });
          }}
        >
          {backref ? (
            <ArrowUpIcon size={12} />
          ) : props.children}
        </a>
      );
    }
    return (
      <a
        className="md-link"
        href={href}
        onClick={(e) => { e.preventDefault(); if (/^https?:/.test(href)) openUrl(href); }}
      >
        <MdLinkContext.Provider value>{props.children}</MdLinkContext.Provider>
      </a>
    );
  },
  code: (props: any) => {
    const txt = mdText(props.children);
    if (!props.className && FILE_REF.test(txt))
      return (
        <RowButton className="file-ref" onClick={() => openFileRef(txt)} title={t("action.open-file", { ref: txt })}>
          <FileIcon size={12} />
          {txt}
        </RowButton>
      );
    return <code className={props.className}>{props.children}</code>;
  },
};

// bulle en streaming : mêmes composants, sauf le code coloré (perf, cf.
// MarkdownCodeBlockStreaming ci-dessus).
export const MD_COMPONENTS_STREAMING = { ...MD_COMPONENTS, pre: MarkdownCodeBlockStreaming };

// ---- rendu par blocs mémoïsés (plan 066, L1) -------------------------------
// Un seul ReactMarkdown sur tout le message re-parse l'intégralité de l'arbre
// à chaque chunk reçu : coûteux, et rien n'empêche un bloc déjà stable de se
// re-mesurer/re-peindre en même temps que la queue en cours de frappe (le
// « respire » du séparateur Working, plan 066 §Why). MdBlock isole chaque
// bloc dans son propre appel ReactMarkdown et se mémoïse sur l'égalité du
// texte du bloc : tant qu'un bloc antérieur ne change pas de contenu, son
// sous-arbre React (et donc le DOM) reste rigoureusement identique.
/**
 * Remet les clôtures de formules affichées sur leur propre ligne. Pour
 * remark-math, un bloc `$$` s'ouvre ET se ferme par un `$$` seul sur sa
 * ligne. Les modèles collent souvent l'un ou l'autre au contenu :
 * « \end{pmatrix}$$ » fait avaler le `$$` et la suite dans la formule
 * (KaTeX rend alors la source en rouge) ; « $$\begin{pmatrix} » fait passer
 * la première ligne pour une méta de clôture, qui disparaît (capture Thierry
 * 2026-09-10). Les blocs de code et les formules `$$…$$` en ligne sont
 * laissés tels quels ; une formule encore ouverte (streaming) aussi.
 */
export function normalizeMathFences(markdown: string): string {
  if (!markdown.includes("$$")) return markdown;
  const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
  const lines = markdown.split(eol);
  const out: string[] = [];
  let fence: string | null = null;
  let i = 0;
  const closer = (from: number) => {
    // Première ligne qui ferme le bloc : `$$` seul (bien formé, rien à faire)
    // ou `$$` collé en fin de ligne (à détacher). Une ligne portant une
    // formule en ligne complète (`… $$x$$ …`) n'est pas une clôture.
    for (let j = from; j < lines.length; j += 1) {
      const t = lines[j].trim();
      if (t === "$$") return { index: j, glued: false };
      if (t.endsWith("$$") && (t.match(/\$\$/g) ?? []).length === 1) return { index: j, glued: true };
    }
    return null;
  };
  while (i < lines.length) {
    const line = lines[i];
    const t = line.trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(t);
    if (fence) { out.push(line); if (t.startsWith(fence)) fence = null; i += 1; continue; }
    if (fenceMatch) { fence = fenceMatch[1]; out.push(line); i += 1; continue; }
    if (t.startsWith("$$") && t.length > 2 && !(t.endsWith("$$") && t.length > 4)) {
      // Ouverture collée : « $$\begin{…} » → `$$` seul, puis le contenu.
      const indent = line.slice(0, line.indexOf("$$"));
      lines.splice(i, 1, indent + "$$", indent + t.slice(2));
      continue; // la boucle retrouve `$$` seul en i et cherche sa clôture
    }
    if (t === "$$") {
      const close = closer(i + 1);
      if (!close) { out.push(...lines.slice(i)); break; }
      out.push(line, ...lines.slice(i + 1, close.index));
      if (close.glued) {
        const body = lines[close.index];
        const trimmed = body.trimEnd();
        out.push(trimmed.slice(0, -2).trimEnd(), body.slice(0, body.length - body.trimStart().length) + "$$");
      } else out.push(lines[close.index]);
      i = close.index + 1;
      continue;
    }
    out.push(line);
    i += 1;
  }
  return out.join(eol);
}

// Un seul paragraphe sans syntaxe Markdown, HTML, maths ni lien GFM.
// Les marqueurs de liste et les quatre espaces d'un bloc de code sont exclus.
// La ponctuation française (y compris les espaces insécables), les
// parenthèses et les pictogrammes ne nécessitent pas de reparcourir le
// Markdown à chaque mot. Garder une liste positive, exclure www. plus bas.
const PLAIN_PROSE = /^ {0,3}\p{L}[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d \u00a0\u202f.,:;!?…'’«»"“”()–—%°±−×≤≥-]*$/u;
const PlainParagraph = memo(function PlainParagraph({ text: block, fade }: { text: string; fade: boolean }) {
  // CommonMark retire les espaces ASCII autour du paragraphe, mais une
  // espace insécable après le dernier mot fait partie du texte à copier.
  let end = block.length;
  while (end && block[end - 1] === " ") end--;
  const text = block.slice(0, end).trimStart();
  return <p>{fade ? fadingWords(text, fadeStart(text)) : text}</p>;
});

const MdBlock = memo(
  function MdBlock({ text, plain, partial, components, remarkPlugins, rehypePlugins, formulas }: {
    text: string;
    plain: "fade" | "still" | null;
    partial: boolean;
    components: any;
    remarkPlugins: any[];
    rehypePlugins: any[];
    formulas: ReturnType<typeof streamingMath>;
  }) {
    // Le séparateur peut arriver un caractère à la fois. Garder le même
    // paragraphe entre le premier saut de ligne et l'ouverture du suivant.
    if (plain) {
      const block = text.endsWith("\r\n") ? text.slice(0, -2) : text.endsWith("\n") ? text.slice(0, -1) : text;
      if (PLAIN_PROSE.test(block) && !/www\./i.test(block)) {
        return <PlainParagraph text={block} fade={plain === "fade"} />;
      }
    }
    const content = partial ? hardenPartialMarkdown(text) : text;
    // Garder le même composant de formule lorsque le bloc cesse d'être
    // celui de queue. La disparition du fondu ne brise pas sa sélection.
    const math = formulas && (content.includes("$") || content.includes("math")) ? formulas : null;
    return (
      <ReactMarkdown remarkPlugins={remarkPlugins}
        rehypePlugins={math ? [math.isolateFormulas, ...rehypePlugins] : rehypePlugins}
        components={math ? { ...components, ...math.formulaComponents } : components}
        remarkRehypeOptions={{ footnoteLabel: t("chat.footnotes"), footnoteBackLabel: t("chat.footnote-back") }}>
        {normalizeMathFences(content)}
      </ReactMarkdown>
    );
  },
);

export type MdBodyProps = {
  text: string;
  /** true pendant le tour en cours : seul le DERNIER bloc est réparé
   * (hardenPartialMarkdown) avant parsing — jamais le message final. */
  streaming: boolean;
  /** Le relais après la fin du tour répare encore le Markdown, sans fondu. */
  animateWords?: boolean;
  components: any;
  remarkPlugins: any[];
  rehypePlugins: any[];
};

// Ne pas remplacer les nœuds d'une plage en cours de sélection. Les lignes
// déjà sans animation n'ont pas d'attribut et gardent leur texte nu.
function selectedRows(rows: WeakSet<Element>) {
  const selection = globalThis.getSelection?.();
  if (!selection || selection.isCollapsed) return;
  const start = (node: Node | null) => {
    const el = node instanceof Element ? node : node?.parentElement;
    const row = el?.closest<HTMLElement>("li, tr");
    return row && rows.has(row) ? Number(row.dataset.fadeStart) : NaN;
  };
  return [start(selection.anchorNode), start(selection.focusNode)].filter(Number.isFinite);
}

/**
 * Point d'entrée du rendu markdown du chat : découpe `text` en blocs stables
 * (splitMarkdownBlocks) et ne réécrit que le dernier pendant le streaming.
 * Les blocs précédents gardent la même référence de texte d'un chunk au
 * suivant, donc MdBlock (React.memo) les saute — seule la queue re-parse.
 */
function MarkdownBlocks({ text, streaming, animateWords = true, components, remarkPlugins, rehypePlugins }: MdBodyProps) {
  const blocks = useMemo(() => splitMarkdownBlocks(text), [text]);
  // En mouvement réduit la réponse reste en cours (Markdown à compléter)
  // mais les nœuds de fondu ne seront jamais animés.
  const fade = streaming && animateWords && !prefersReducedMotion();
  // Fade par mots (plan 067) : le bloc de queue — le seul dont le texte change
  // pendant le streaming — reçoit rehypeWordFade en plus des plugins courants.
  // Mémoïsé pour garder une identité stable (MdBlock compare par référence).
  const selectionScope = useMemo(() => {
    if (!fade) return null;
    // Un passage sélectionné dans le volet voisin ne doit pas modifier
    // cette réponse. Ne retenir aucune rangée après son retrait du DOM.
    const rows = new WeakSet<Element>();
    const mark = (node: Element | null) => { if (node) rows.add(node); };
    return { mark, selection: () => selectedRows(rows) };
  }, [fade]);
  const tailRehypePlugins = useMemo(
    () => selectionScope ? [...rehypePlugins, [rehypeWordFade, selectionScope]] : rehypePlugins,
    [rehypePlugins, selectionScope],
  );
  const formulas = streaming && components === MD_COMPONENTS_STREAMING
    ? streamingMath(remarkPlugins, rehypePlugins) : null;
  const plain = streaming && components === MD_COMPONENTS_STREAMING && usesDefaultMarkdown(remarkPlugins, rehypePlugins);
  const tailRemarkPlugins = useMemo(() => [...remarkPlugins, remarkStreamingBlocks], [remarkPlugins]);
  return (
    <>
      {blocks.map((block, index) => {
        const isLast = index === blocks.length - 1;
        return (
          <MdBlock
            key={index}
            text={block}
            partial={streaming && isLast}
            plain={plain ? (fade && isLast ? "fade" : "still") : null}
            components={components}
            formulas={formulas}
            remarkPlugins={plain && isLast ? tailRemarkPlugins : remarkPlugins}
            rehypePlugins={fade && isLast ? tailRehypePlugins : rehypePlugins}
          />
        );
      })}
    </>
  );
}

export function MdBody(props: MdBodyProps) {
  const segments = useMemo(() => splitInsightBlocks(linkKernelCells(dropEchoedPassageQuotes(props.text, props.streaming)), props.streaming),
    [props.text, props.streaming]);
  return <>{segments.map((segment, index) => {
    const streaming = props.streaming && index === segments.length - 1
      && (segment.kind === "markdown" || !segment.complete);
    return segment.kind === "markdown" ? <MarkdownBlocks key={segment.start}
      {...props} text={segment.text} streaming={streaming} /> : (
      <aside key={segment.start} className="chat-insight" aria-label="Insight">
        <div className="chat-insight-title">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M8 1.5 9.7 6.3 14.5 8 9.7 9.7 8 14.5 6.3 9.7 1.5 8 6.3 6.3Z"
              stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
          </svg>
          <span>Insight</span>
        </div>
        <div className="chat-insight-body">
          <MarkdownBlocks {...props} text={segment.text} streaming={streaming} />
        </div>
      </aside>
    );
  })}</>;
}

/** Prose de l'agent hors du fil (plan proposé, plan à valider, Quick Ask) :
 *  même rendu qu'une réponse, donc les mêmes tableaux et les mêmes liens. Un
 *  `<a>` nu y remplaçait toute l'app par la page du lien. */
export function AgentProse({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const plugins = useMdPlugins();
  return <MdBody text={normalizeMathDelimiters(text)} streaming={streaming}
    components={streaming ? MD_COMPONENTS_STREAMING : MD_COMPONENTS}
    remarkPlugins={plugins.remark} rehypePlugins={plugins.rehype} />;
}

// compat : consommateurs non-composants (valeur au boot, sans maths)
export const MD_REMARK_PLUGINS = BASE_PLUGINS.remark;
export const MD_REHYPE_PLUGINS: any[] = BASE_PLUGINS.rehype;

import { useEffect, useState } from "react";
import remarkGfm from "remark-gfm";
import remarkInlineHtml from "../../lib/remarkInlineHtml";
import rehypeTableLabels from "../../lib/rehypeTableLabels";

// ---- maths HORS du chemin critique (plan 022) -----------------------------
// KaTeX + remark-math (273 KB min / 82 KB gzip) se chargent à l'IDLE du boot,
// jamais dans l'entrée. Avant chargement, $x^2$ s'affiche en texte brut puis
// s'upgrade au chargement — aucun contenu perdu, aucun blocage du premier
// rendu. remark-math : singleDollarTextMath au défaut (usage scientifique).
// throwOnError:false — un LaTeX invalide ne fait jamais planter le rendu.
type MdPlugins = { remark: any[]; rehype: any[] };
let mathPlugins: (MdPlugins & { formulas: typeof import("./mdStreamingMath") }) | null = null;
const mathListeners = new Set<() => void>();

function loadMath() {
  if (mathPlugins) return;
  Promise.all([
    import("remark-math"),
    import("./mdStreamingMath"),
    import("katex/dist/katex.min.css"),
  ]).then(([rm, formulas]) => {
    mathPlugins = {
      remark: [GFM_PLUGIN, rm.default, remarkInlineHtml],
      rehype: [formulas.renderMath, rehypeTableLabels],
      formulas,
    };
    mathListeners.forEach((cb) => cb());
    mathListeners.clear();
  }).catch(() => { /* offline : le markdown reste fonctionnel sans maths */ });
}
if (typeof requestIdleCallback === "function") requestIdleCallback(() => loadMath());
else setTimeout(loadMath, 400);

// singleTilde:false — GFM accepte `~mot~` comme barré, mais dans un chat
// scientifique le tilde SEUL est l'espace insécable LaTeX (« 10~m … 20~m ») :
// tout le texte entre deux tildes se faisait rayer (capture Thierry
// 2026-08-22). Le barré volontaire reste disponible via `~~texte~~`.
const GFM_PLUGIN = [remarkGfm, { singleTilde: false }] as const;
export const BASE_PLUGINS: MdPlugins = { remark: [GFM_PLUGIN, remarkInlineHtml], rehype: [rehypeTableLabels] };

/** Les extensions fournies par un appelant doivent toujours voir le texte. */
export function usesDefaultMarkdown(remark: any[], rehype: any[]): boolean {
  return (remark === BASE_PLUGINS.remark && rehype === BASE_PLUGINS.rehype)
    || !!streamingMath(remark, rehype);
}

export function streamingMath(remark: any[], rehype: any[]) {
  return mathPlugins && remark === mathPlugins.remark && rehype === mathPlugins.rehype ? mathPlugins.formulas : null;
}

/** Plugins markdown courants — se mettent à jour une fois KaTeX chargé. */
export function useMdPlugins(): MdPlugins {
  const [plugins, setPlugins] = useState<MdPlugins>(mathPlugins ?? BASE_PLUGINS);
  useEffect(() => {
    if (mathPlugins) { setPlugins(mathPlugins); return; }
    const cb = () => setPlugins(mathPlugins!);
    mathListeners.add(cb);
    return () => { mathListeners.delete(cb); };
  }, []);
  return plugins;
}

export const MarkdownTable = (props: any) => (
  <div className="md-table">
    <table data-even={props["data-even"]} data-stack={props["data-stack"]} data-dense={props["data-dense"]} style={props.style}>
      {props.children}
    </table>
  </div>
);

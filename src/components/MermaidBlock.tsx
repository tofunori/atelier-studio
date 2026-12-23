// Rendu des diagrammes Mermaid dans les messages finaux (JAMAIS en
// streaming — voir Chat.tsx : MD_COMPONENTS_STREAMING garde le bloc de code
// en clair). Intégration par composant custom (pas rehype-mermaid, pas de
// plugin remark) : on intercepte language-mermaid dans le composant `pre`.
//
// Moteur : Pele (obsidianmd/pele, MIT), qui lit la syntaxe Mermaid et rend un
// SVG sans dépendance. Remplace mermaid.js (2026-10-18) :
// - import("pele") dynamique, promesse module-level partagée (lazy, jamais
//   dans le chunk principal — vite code-split automatiquement les import()).
// - parse() avant mount() : un diagramme invalide ou d'un type inconnu
//   retombe sur le bloc de code normal + mention sobre, jamais sur le message
//   d'erreur de Pele.
// - Contenu LLM non fiable : liens et images désactivés (une image ferait une
//   requête réseau, un lien naviguerait la webview). Pele échappe le texte et
//   ignore les callbacks `click`.
// - Theming : Pele lit ses variables CSS (--pele-*), branchées sur les tokens
//   dans MermaidBlock.css : la bascule clair/sombre ne re-rend rien.
// - mount() adapte la mise en page à la largeur du conteneur (et la refait
//   au redimensionnement) au lieu de rétrécir le dessin.
// - En grand : la visionneuse des images (lib/pictures), où le diagramme est
//   retracé à la largeur de la fenêtre.

import { useCallback, useEffect, useRef, useState } from "react";
import { CodeIcon, Maximize2Icon, WorkflowIcon } from "lucide-react";
import type { MountOptions } from "pele";
import { t } from "../lib/i18n";
import { openPicture } from "../lib/pictures";
import { PictureButton } from "./Pictures";
import { CopyButton, IconButton } from "./ui";
import "./MermaidBlock.css";

type PeleModule = typeof import("pele");

// Promesse module-level partagée : un seul import("pele") pour toute la
// session, même si plusieurs diagrammes sont rencontrés en parallèle.
let peleModulePromise: Promise<PeleModule> | null = null;
function loadPele(): Promise<PeleModule> {
  if (!peleModulePromise) peleModulePromise = import("pele");
  return peleModulePromise;
}

/** Options communes : taille de texte du système (13 px), rien qui sorte du SVG. */
export const PELE_OPTIONS = { fontSize: 13, links: false, images: false } as const satisfies MountOptions;

/** Bord de la fenêtre et marge de la carte, de chaque côté du diagramme en grand. */
const LARGE_MARGIN = 72;

type RenderState = { status: "loading" } | { status: "ready"; pele: PeleModule } | { status: "invalid" };

/** Valide le source sans le dessiner : invalide ou type inconnu → bloc de code. */
async function prepareDiagram(source: string): Promise<RenderState> {
  try {
    const pele = await loadPele();
    pele.parse(source);
    return { status: "ready", pele };
  } catch {
    return { status: "invalid" };
  }
}

/** Le diagramme pour la visionneuse : tracé pour la largeur de la fenêtre, avec
 *  les polices de l'aperçu (Pele mesure le texte avec elles). */
function drawLarge(pele: PeleModule, source: string, inline: Element | null) {
  const style = inline && getComputedStyle(inline);
  const font = (name: string) => style?.getPropertyValue(name).trim() || undefined;
  return pele.render(source, {
    ...PELE_OPTIONS,
    fontFamily: font("--pele-font"),
    fontFamilyMono: font("--pele-font-mono"),
    maxWidth: window.innerWidth - 2 * LARGE_MARGIN,
  });
}

/**
 * Ref de rappel qui monte le diagramme dans l'élément et le démonte avec lui
 * (React 19 : la ref renvoie son nettoyage). Stable tant que pele et source ne
 * changent pas, donc les re-rendus de la liste ne remontent rien.
 */
function usePeleMount(pele: PeleModule | null, source: string, onInvalid: () => void) {
  return useCallback(
    (el: HTMLElement | null) => {
      if (!el || !pele) return;
      let mounted: ReturnType<PeleModule["mount"]> | null = null;
      try {
        mounted = pele.mount(el, source, { ...PELE_OPTIONS, zoom: false, onError: onInvalid });
      } catch {
        onInvalid();
      }
      return () => {
        mounted?.destroy();
        el.replaceChildren();
      };
    },
    [pele, source, onInvalid],
  );
}

// ============================================================
// Composant
// ============================================================

export type MermaidBlockProps = {
  source: string;
  /** Coloration syntaxique injectée depuis Chat.tsx (même cache/hljs que les
   * autres blocs de code) — évite un import circulaire avec Chat.tsx. */
  highlight: (raw: string, lang: string) => string;
};

type ViewMode = "diagram" | "code";

export function MermaidBlock({ source, highlight }: MermaidBlockProps) {
  const [state, setState] = useState<RenderState>({ status: "loading" });
  const [mode, setMode] = useState<ViewMode>("diagram");
  const drawn = useRef<HTMLSpanElement | null>(null);

  // rendu initial / re-validation si le source change (guard "toujours monté").
  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    void prepareDiagram(source).then((next) => {
      if (alive) setState(next);
    });
    return () => {
      alive = false;
    };
  }, [source]);

  const markInvalid = useCallback(() => setState({ status: "invalid" }), []);
  const pele = state.status === "ready" ? state.pele : null;
  const mount = usePeleMount(pele, source, markInvalid);
  const draw = useCallback((el: HTMLSpanElement | null) => { drawn.current = el; return mount(el); }, [mount]);
  const shown = mode === "diagram" && pele != null;

  return (
    <div className="codeblock mermaid-block not-typeset">
      <div className="codeblock-bar">
        {shown ? <span className="codeblock-name"><WorkflowIcon size={14} />{t("chat.diagram")}</span>
          : <span className="codeblock-lang">mermaid</span>}
        <div className="codeblock-bar-actions">
          {shown && (
            <IconButton size="s" label={t("picture.enlarge")} title={t("picture.enlarge")}
              onClick={() => {
                const thumb = drawn.current?.closest<HTMLElement>("[data-picture]");
                if (thumb) openPicture(thumb);
              }}>
              <Maximize2Icon size={14} />
            </IconButton>
          )}
          {pele && (
            <IconButton size="s" label={t("chat.view-code")} title={t("chat.view-code")} aria-pressed={mode === "code"}
              onClick={() => setMode((m) => (m === "diagram" ? "code" : "diagram"))}>
              <CodeIcon size={14} />
            </IconButton>
          )}
          <CopyButton text={source} label={t("kernel.copy")} />
        </div>
      </div>
      {shown ? (
        <PictureButton className="mermaid-svg-wrap" aria-label={t("chat.diagram-enlarge")} picture={{
          name: t("chat.diagram"),
          drawing: () => drawLarge(pele, source, drawn.current),
          actions: () => <CopyButton text={source} label={t("kernel.copy")} size="m" />,
        }}>
          <span ref={draw} className="mermaid-svg" />
        </PictureButton>
      ) : (
        <>
          <pre>
            <code
              className="hljs language-mermaid"
              dangerouslySetInnerHTML={{ __html: highlight(source, "mermaid") }}
            />
          </pre>
          {state.status === "invalid" && <div className="mermaid-invalid-note">{t("chat.mermaid-invalid")}</div>}
        </>
      )}
    </div>
  );
}

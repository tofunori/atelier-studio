// Onglets du pane focalisé, dans la barre du haut (lot 068). Ils vivaient
// dans le rail depuis `806a20bb` (« le rail porte les onglets, la bande
// disparaît »), réduits à un monogramme de deux lettres faute de place à
// 48 px : `methods_en.tex` et `memoire.tex` donnaient tous deux « me », et il
// fallait survoler chaque tuile pour savoir laquelle était laquelle. La barre
// du haut a la largeur qui manquait — le nom s'écrit, l'extension distingue,
// et la croix de fermeture tient sans manger le libellé.
//
// Le rail garde ce qu'il sait porter : les vues, les projets, l'activité.
import { requestWorkspacePaneMenu } from "../lib/workspacePaneMenu";
import { useLayoutEffect, useRef, useState } from "react";
import { MessageSquareIcon } from "lucide-react";
import { t } from "../lib/i18n";
import { moveDocumentTabFocus } from "../lib/surfaceKeyboard";
import { CloseIcon } from "./icons";
import { type Surface } from "./surfaces";
import { parseWorkspaceTabId } from "../lib/workspaceLayout";
import { dispatchWorkspacePointerDragStart, shouldSuppressWorkspaceSourceClick } from "../lib/workspaceDrag";
import { LazyDropdownMenu } from "./ui/LazyDropdownMenu";
import { IconButton, RowButton } from "./ui";
import "../styles/document-tabs.css";
import { FileGlyph, type FileKind } from "./fileGlyphs";
import { fileKind } from "../lib/fileKind";

/** Au-delà, les onglets passent dans le menu de débordement, qui affiche les
 *  noms complets. Huit tiennent sur 1440 px une fois la recherche réduite à
 *  son icône et les surfaces épinglées ramenées à trois (lot 068) — soit
 *  autant que les huit tuiles du rail, mais nommés. */
export const MAX_TABS = 8;

export type PaneTab = {
  id: string;
  title: string;
  url?: string;
  /** onglet du pane : document, surface, agent ou IDE (plan 057) */
  kind?: "document" | "surface" | "agent" | "ide";
  surface?: Surface;
};

/** Nom affiché : dernier segment du chemin, extension GARDÉE — c'est elle qui
 *  sépare `memoire.tex` de `memoire.pdf`. La troncature est laissée au CSS
 *  (ellipse), jamais calculée ici : elle dépend de la largeur réelle. */
export function tabLabel(title: string): string {
  const base = (String(title ?? "").split("/").pop() ?? "").trim();
  // L'éditeur LaTeX en mode PDF s'intitule « memoire.tex — PDF » : dans un
  // onglet, ce suffixe long faisait de « .tex — PDF » une fausse extension
  // que l'ellipse séparait du nom (« supple…  .tex — PDF »). On montre ce
  // qu'on voit : le PDF, `memoire.pdf`.
  const pdf = /^(.+?)(?:\.[^.\s]+)?\s+—\s+PDF$/.exec(base);
  if (pdf) return `${pdf[1]}.pdf`;
  return base || t("tabs.untitled");
}

/** Coupe le nom en tronc + extension : l'ellipse mord le TRONC, l'extension
 *  reste toujours lisible (`methods_e….tex`). Couper la fin, comme le faisait
 *  un simple `text-overflow`, effaçait justement ce qui sépare `memoire.tex`
 *  de `memoire.pdf`. */
export function splitLabel(label: string): { stem: string; ext: string } {
  const dot = label.lastIndexOf(".");
  if (dot <= 0 || dot === label.length - 1) return { stem: label, ext: "" };
  return { stem: label.slice(0, dot), ext: label.slice(dot) };
}

/** Dossier parent, pour distinguer deux fichiers homonymes ouverts ensemble. */
export function parentFolder(title: string): string {
  const parts = String(title ?? "").split("/").filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2] : "";
}

/** id d'onglet → préfixe de dossier à afficher, vide quand le nom suffit.
 *  N'ajoute JAMAIS de préfixe à un nom unique : la barre resterait bruyante
 *  pour régler un problème qui ne se pose pas. */
export function folderPrefixes(tabs: PaneTab[]): Map<string, string> {
  const seen = new Map<string, number>();
  for (const tab of tabs) {
    const label = tabLabel(tab.title);
    seen.set(label, (seen.get(label) ?? 0) + 1);
  }
  const out = new Map<string, string>();
  for (const tab of tabs) {
    const folder = (seen.get(tabLabel(tab.title)) ?? 0) > 1 ? parentFolder(tab.title) : "";
    if (folder) out.set(tab.id, folder);
  }
  return out;
}

/** Le TITRE d'abord : un document s'ouvre dans la page de son éditeur, donc
 *  son URL finit par `latex_studio.html` ou `docx_studio.html` et donnait à
 *  tous les onglets la même icône « code ». L'URL ne sert que pour un titre
 *  sans extension. */
export function extensionOf(tab: PaneTab): string {
  const title = String(tab.title ?? "");
  if (/\s—\sPDF$/.test(title)) return "pdf";
  const read = (source: string) => (/\.([a-z0-9]+)(?:[?#].*)?$/i.exec(source)?.[1] ?? "").toLowerCase();
  return read(title) || read(String(tab.url ?? ""));
}

/** Type de glyphe : le même classement que l'explorateur (fileKind), pour
 *  qu'un fichier porte la même forme et la même teinte partout. */
export function kindOf(tab: PaneTab): FileKind {
  return fileKind(extensionOf(tab));
}

function KindGlyph({ kind }: { kind: FileKind }) {
  return <FileGlyph className="topbar-tab-kind" kind={kind} size={14} />;
}

/** Icône de tête : un fil d'agent porte sa bulle, un fichier son type. Les
 *  surfaces et l'IDE n'arrivent jamais ici — voir `isDocumentTab`. */
export function tabIcon(tab: PaneTab) {
  if (tab.kind === "agent") {
    return (
      <MessageSquareIcon size={14} className="topbar-tab-kind" />
    );
  }
  return <KindGlyph kind={kindOf(tab)} />;
}

/**
 * Le ruban ne porte que ce qu'on a OUVERT, jamais où l'on travaille.
 *
 * Une surface (Galerie, Narval, Terminal, Git…) et l'IDE sont des
 * destinations : elles ont chacune leur icône dans le groupe de droite de la
 * même barre, avec le soulignement accent qui dit laquelle est active. Les
 * laisser aussi dans le ruban les faisait apparaître DEUX FOIS à quarante
 * pixels d'écart, et mettait sur une même ligne deux natures qui ne
 * répondent pas à la même question.
 *
 * Un fil d'agent, lui, reste : ce n'est pas un fichier, mais il n'a AUCUNE
 * icône à droite — l'exclure le rendrait introuvable et infermable depuis la
 * barre, c'est-à-dire l'onglet fantôme qu'on vient justement de supprimer.
 */
export function isDocumentTab(tab: PaneTab): boolean {
  return tab.kind !== "surface" && tab.kind !== "ide";
}

let ruler: CanvasRenderingContext2D | null = null;

/** Règle de mesure à la police des onglets, au gras de l'onglet ACTIF pour
 *  tous : changer d'onglet ne change ni une largeur ni une lettre. Nulle sans
 *  canvas (jsdom). */
function rulerFor(name: HTMLElement): CanvasRenderingContext2D | null {
  ruler ??= document.createElement("canvas").getContext("2d");
  if (!ruler) return null;
  const style = getComputedStyle(name);
  ruler.font = `500 ${style.fontSize} ${style.fontFamily}`;
  return ruler;
}

/** Ce que l'onglet porte autour du nom : 8 + icône 14 + 6 à gauche, et à
 *  droite la place de la croix. */
const TAB_CHROME = 54;
/** Place de la croix : elle se rend la première quand la barre se remplit. */
const CLOSE_ROOM = 18;

type TabFit = { stem?: string; tight?: boolean };

/** Deux mesures par onglet, à la police réelle :
 *  - `width`, sa largeur voulue : le nom entier et la place de la croix. Elle
 *    ne dépend jamais de l'onglet actif, donc cliquer ne déplace rien ;
 *  - `fits`, ce qu'il faut céder quand la barre l'a resserré : la place de la
 *    croix d'abord (`tight`, elle ne se montre plus qu'au survol), puis les
 *    lettres du TRONC, au caractère près (`supplem….tex`). L'ellipse CSS
 *    laissait un trou entre « … » et l'extension. */
function measureTabs(tabs: HTMLElement[]): { widths: Record<string, number>; fits: Record<string, TabFit> } {
  const widths: Record<string, number> = {};
  const fits: Record<string, TabFit> = {};
  for (const tab of tabs) {
    const id = tab.dataset.tabId;
    const name = tab.querySelector<HTMLElement>(".topbar-tab-name");
    const stem = name?.querySelector<HTMLElement>(".topbar-tab-stem")?.dataset.stem ?? "";
    if (!id || !name || !stem) continue;
    const measure = rulerFor(name);
    if (!measure) break;
    const folder = name.querySelector(".topbar-tab-folder")?.textContent ?? "";
    const ext = name.querySelector(".topbar-tab-ext")?.textContent ?? "";
    const width = (text: string) => measure.measureText(folder + text + ext).width;
    const whole = width(stem);
    widths[id] = Math.ceil(whole) + TAB_CHROME;
    const room = name.clientWidth - 1;
    if (whole + CLOSE_ROOM <= room + 1) continue;
    fits[id] = { tight: true };
    if (whole <= room || stem.length < 2) continue;
    let low = 1, high = stem.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (width(`${stem.slice(0, mid)}…`) <= room) low = mid; else high = mid - 1;
    }
    fits[id].stem = `${stem.slice(0, low).trimEnd()}…`;
  }
  return { widths, fits };
}

const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);

export default function TopBarTabs(p: {
  tabs: PaneTab[];
  allTabsMenu?: boolean;
  activeTab: string | null;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const documents = p.tabs.filter(isDocumentTab);
  const strip = useRef<HTMLDivElement>(null);
  // Chaque onglet a la largeur de son nom. Quand la place manque, seuls les
  // noms longs cèdent (min-width en CSS) ; arrivés à leur minimum, les derniers
  // onglets passent dans le menu « +N » au lieu d'être coupés au bord.
  // `fit` = combien d'onglets on montre ; il redescend tant que le dernier
  // déborde, et repart du maximum quand la place disponible change.
  const [fit, setFit] = useState(MAX_TABS);
  const [, setResized] = useState(0);
  const [sizes, setSizes] = useState<ReturnType<typeof measureTabs>>({ widths: {}, fits: {} });
  const counted = useRef(p.tabs.length);
  // Sans SF Pro (Linux), la police de l'interface est Inter, qui arrive parfois
  // après la première mesure. La barre garde sa largeur, les lettres non : un
  // nom abrégé trop tôt restait coupé. WebKit n'envoie jamais « loadingdone » :
  // on attend `ready`, que chaque nouveau chargement renouvelle.
  useLayoutEffect(() => {
    const fonts = document.fonts as FontFaceSet | undefined;
    if (!fonts) return;
    let gone = false;
    const measureWhenReady = () => {
      void fonts.ready.then(() => {
        if (gone) return;
        setFit(MAX_TABS);
        setResized(count => count + 1);
      });
    };
    measureWhenReady();
    fonts.addEventListener("loading", measureWhenReady);
    return () => {
      gone = true;
      fonts.removeEventListener("loading", measureWhenReady);
    };
  }, []);
  useLayoutEffect(() => {
    const element = strip.current;
    if (!element) return;
    // un onglet de plus ou de moins : on remesure depuis le maximum
    if (counted.current !== p.tabs.length) {
      counted.current = p.tabs.length;
      if (fit < MAX_TABS) { setFit(MAX_TABS); return; }
    }
    const tabs = Array.from(element.querySelectorAll<HTMLElement>(".topbar-tab"));
    const bounds = element.getBoundingClientRect();
    if (!bounds.width || tabs.length === 0) return;
    const { widths, fits } = measureTabs(tabs);
    const known = { ...sizes.widths, ...widths };
    if (!same(known, sizes.widths)) { setSizes({ widths: known, fits }); return; }
    // une barre très étroite masque les onglets inactifs (@container dans
    // local-headers.css) : masqué compte comme « ne tient pas »
    // la marge invisible de la bande est au pied de l'onglet actif, pas aux
    // onglets : comptée comme place libre, elle les laissait mordre sur le ⌄
    const edge = bounds.right - parseFloat(getComputedStyle(element).paddingRight || "0");
    const outside = (node: Element) => getComputedStyle(node).display === "none"
      || node.getBoundingClientRect().right > edge + 1;
    const first = tabs.findIndex(outside);
    const more = element.querySelector(".topbar-tab-more");
    const next = first >= 0 ? first : more && outside(more) ? tabs.length - 1 : tabs.length;
    // même l'actif masqué (barre minuscule) : tout passe dans le compteur
    if (next < tabs.length) { setFit(next === 0 && getComputedStyle(tabs[0]).display === "none" ? 0 : Math.max(1, next)); return; }
    if (!same(fits, sizes.fits)) setSizes({ widths: known, fits });
  });
  // Sans document, rien n'est rendu : la barre se surveille dès le premier
  // ouvert. Posé au montage seulement, l'observateur ne trouvait rien à suivre
  // et resserrer la fenêtre coupait les derniers onglets et leur « +N ».
  const empty = documents.length === 0;
  useLayoutEffect(() => {
    const element = strip.current;
    const host = element?.closest(".topbar-right") ?? element?.parentElement;
    if (!host) return;
    // la tête de la bande (Galerie, épingles, surface ouverte) prend sa place
    // sur la leur : une épingle de plus, et on remesure
    const lead = host.querySelector(".topbar-surfaces");
    let width = -1;
    const observer = new ResizeObserver(() => {
      const next = host.getBoundingClientRect().width - (lead?.getBoundingClientRect().width ?? 0);
      if (Math.abs(next - width) < 1) return;
      width = next;
      // `fit` peut déjà valoir le maximum : le compteur force quand même un
      // rendu, donc une nouvelle mesure
      setFit(MAX_TABS);
      setResized(count => count + 1);
    });
    observer.observe(host);
    if (lead) observer.observe(lead);
    return () => observer.disconnect();
  }, [empty]);

  // aucun document ouvert : le ruban DISPARAÎT au lieu d'afficher un vide —
  // la barre retrouve exactement sa forme d'avant le lot 068
  if (empty) return null;

  // l'onglet actif reste toujours dans la barre, à la dernière place visible
  const shown = Math.min(fit, MAX_TABS);
  const head = documents.slice(0, shown);
  const active = documents.find(tab => tab.id === p.activeTab);
  const visible = shown > 0 && active && !head.includes(active) ? [...head.slice(0, shown - 1), active] : head;
  const overflow = documents.filter(tab => !visible.includes(tab));
  const prefixes = folderPrefixes(visible);

  return (
    <div ref={strip} className="topbar-tabs" role="group" aria-label={t("tabs.open-files")}
      onKeyDown={event => moveDocumentTabFocus(event, ".topbar-tab-main")}>
      {visible.map((tab) => {
        // Le glisser d'un onglet vers un autre pane suivait les tuiles du
        // rail depuis la disparition de la bande ; il suit les onglets ici,
        // même mécanisme et même cible.
        const ref = parseWorkspaceTabId(tab.id);
        const label = tabLabel(tab.title);
        const on = tab.id === p.activeTab;
        const width = sizes.widths[tab.id];
        const cut = sizes.fits[tab.id];
        return (
          <span key={tab.id} className={`topbar-tab document-tab-shell ${on ? "on" : ""}`} data-active={on} data-tab-id={tab.id}
            data-tight={cut?.tight ? "" : undefined}
            style={width ? { "--tab-w": `${width}px` } as React.CSSProperties : undefined}
            // clic droit = actions de CE document (scinder, épingler, couleur,
            // fermer le pane) ; l'icône isolée qui les portait est partie
            onContextMenu={(event) => {
              if (!on) p.onSelectTab(tab.id);
              requestWorkspacePaneMenu(event, { id: tab.id });
            }}>
            <RowButton
              className="topbar-tab-main"
              // le chemin complet, utile dès que l'ellipse mord. L'ancienne
              // infobulle annonçait « — ⌥N » : ce raccourci n'a JAMAIS existé
              // (aucun handler alt+chiffre dans l'app), il est parti avec.
              title={tab.title}
              aria-current={on ? "page" : undefined}
              onClickCapture={(event: React.MouseEvent) => {
                if (!ref || !shouldSuppressWorkspaceSourceClick(ref)) return;
                event.preventDefault();
                event.stopPropagation();
              }}
              onPointerDown={(event: React.PointerEvent) => {
                if (ref) dispatchWorkspacePointerDragStart(event.nativeEvent, ref);
              }}
              onClick={() => p.onSelectTab(tab.id)}
              onAuxClick={(event: React.MouseEvent) => {
                // clic milieu = fermer, comme dans toute bande d'onglets —
                // la croix reste là pour ceux qui ne le savent pas
                if (event.button !== 1) return;
                event.preventDefault();
                p.onCloseTab(tab.id);
              }}
            >
              {tabIcon(tab)}
              {/* tronc, extension et dossier vivent dans UNE seule boîte :
                  RowButton pose une gouttière entre chacun de ses enfants
                  directs, qui disloquait le nom en « methods_en .tex ». */}
              <span className="topbar-tab-name">
                {prefixes.get(tab.id) && (
                  <span className="topbar-tab-folder">{prefixes.get(tab.id)}/</span>
                )}
                <span className="topbar-tab-stem" data-stem={splitLabel(label).stem}>{cut?.stem ?? splitLabel(label).stem}</span>
                {splitLabel(label).ext && (
                  <span className="topbar-tab-ext">{splitLabel(label).ext}</span>
                )}
              </span>
            </RowButton>
            <IconButton
              className="topbar-tab-close document-tab-close"
              label={`${t("action.close-tab")} · ${label}`}
              title={t("action.close-tab")}
              onClick={() => p.onCloseTab(tab.id)}
            >
              <CloseIcon size={12} />
            </IconButton>
          </span>
        );
      })}
      {overflow.length > 0 && (
        <LazyDropdownMenu
          open={menuOpen}
          onOpenChange={setMenuOpen}
          align="start"
          label={t("tabs.open-files")}
          // « +4 » plutôt qu'un chevron : celui du menu des surfaces suit juste à
          // droite, deux ⌄ côte à côte ne disaient pas lequel faisait quoi
          trigger={<RowButton className="topbar-tab-more" aria-label={t("tabs.open-files")}>+{overflow.length}</RowButton>}
          items={documents.map((tab) => ({
            key: tab.id,
            label: tabLabel(tab.title),
            onSelect: () => p.onSelectTab(tab.id),
          }))}
        />
      )}
    </div>
  );
}

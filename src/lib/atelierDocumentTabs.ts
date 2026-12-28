import { withAtelierNonce, withAtelierToken } from "./ipc";
import { atelierTabIdentity, stableTabId } from "./workspaceLayout";

export type AtelierTab = {
  id: string;
  url: string;
  title: string;
  color?: string;
  pinned?: boolean;
  kind?: "term";
  cwd?: string;
  projectRoot?: string;
};

export type OpenFileTabOptions = {
  diff?: boolean;
  baseSha?: string | null;
  page?: number | null;
  /** Un passage annoté d'un PDF, choisi dans la liste du lecteur. */
  annot?: string;
  /** Ouvrir le code source d'une page HTML ou d'un cahier. */
  source?: boolean;
  raw?: boolean;
};

export function rendersHtml(file: string, line: string | null | undefined, options: OpenFileTabOptions): boolean {
  return /\.html?$/i.test(file) && !line && !options.diff && !options.source;
}

type DocumentLocation =
  | { kind: "project" | "associated"; root: string }
  | { kind: "outside"; token: string };

/** L'appelant décide en amont des fichiers confiés au système et des figures
 * de la galerie. Ici les éditeurs emploient un chemin absolu, les lecteurs un
 * chemin relatif au serveur du fichier, y compris pour un dossier associé. */
export function atelierDocumentUrl(args: {
  server: string;
  location: DocumentLocation;
  file: string;
  line?: string | null;
  options: OpenFileTabOptions;
  nonce: string;
}): string {
  const { server, location, file, line, options, nonce } = args;
  const origin = new URL(server).origin;
  const ext = file.split(".").pop()?.toLowerCase() ?? "";
  const outside = location.kind === "outside";
  const path = encodeURIComponent(outside ? file : `${location.root}/${file}`);
  const editor = (name: string) => `${origin}/.fig_thumbs/${name}.html?path=${path}`;
  const lineQ = line ? `&line=${encodeURIComponent(line)}` : "";
  const diffQ = options.diff ? "&diff=1" : "";
  const baseQ = options.baseSha && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(options.baseSha)
    ? `&base=${options.baseSha}` : "";
  const linked = location.kind === "associated";
  const linkedSource = linked && (line || options.diff);
  let url: string;
  if (!outside && !linkedSource && (ext === "pdf" || ext === "svg")) {
    const page = options.page;
    const pageQ = ext === "pdf" && typeof page === "number" && Number.isInteger(page) && page >= 1 && page <= 100_000
      ? `&page=${page}` : "";
    const annotQ = ext === "pdf" && options.annot ? `&annot=${encodeURIComponent(options.annot)}` : "";
    url = `${origin}/.fig_thumbs/${ext}_viewer.html?file=${encodeURIComponent(file)}${pageQ}${annotQ}`;
  } else if (!outside && ext === "docx") {
    url = editor("docx_studio") + lineQ;
  } else if (ext === "ipynb" && !options.source && !line) {
    url = editor("ipynb_studio") + diffQ + (linked ? "" : baseQ);
  } else if (location.kind === "project" && (options.raw || rendersHtml(file, line, options))) {
    url = `${origin}/${file}`;
  } else if (linked && !linkedSource && ["png", "jpg", "jpeg", "webp", "gif", "html", "htm"].includes(ext)) {
    url = `${origin}/${file.split("/").map(encodeURIComponent).join("/")}`;
  } else if (ext === "md" && !options.diff && !linkedSource) {
    url = editor("md_studio");
  } else {
    url = editor(ext === "md" || ext === "ipynb" ? "code_editor" : "latex_studio")
      + lineQ + diffQ + (linked && !linkedSource ? "" : baseQ);
  }
  const target = withAtelierNonce(url, nonce);
  return outside ? withAtelierToken(target, location.token) : target;
}

/** L'id doit être connu avant le setState. Deux clics dans le même tour
 * peuvent lire la même liste vide, puis passer par deux mises à jour React.
 * Une source partagée par deux projets doit rester dans son projet hôte. */
export function planDocumentTab(
  tabs: AtelierTab[],
  document: { url: string; title: string; projectRoot: string; pinned?: boolean },
  associated = false,
) {
  const identity = atelierTabIdentity(document.url);
  const find = (current: AtelierTab[]) => current.find((tab) =>
    tab.kind !== "term" && (!tab.projectRoot || tab.projectRoot === document.projectRoot)
    && atelierTabIdentity(tab.url) === identity);
  const existing = find(tabs);
  const id = existing?.id ?? stableTabId(associated ? `${document.projectRoot}\0${identity}` : identity);
  return {
    id,
    sameUrl: existing?.url === document.url,
    apply(current: AtelierTab[]): AtelierTab[] {
      const match = find(current);
      if (!match) return [...current, { ...document, id }];
      if (match.url === document.url) return current;
      return current.map((tab) => tab === match ? { ...tab, url: document.url } : tab);
    },
  };
}

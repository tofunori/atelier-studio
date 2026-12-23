// /plugins, dans un chat Codex : ce qui est installé, qu'un clic mentionne dans
// le message, et le catalogue des apps à connecter.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { PuzzleIcon } from "lucide-react";
import { french } from "../lib/frenchSpaces";
import { getResolvedLanguage, t } from "../lib/i18n";
import { pluginCanAttach, type PluginCatalogEntry } from "../lib/plugins";
import { moveRowFocus } from "../lib/rowFocus";
import { useCodexApps } from "../lib/useCodexApps";
import { ArrowUpRightIcon, RefreshIcon } from "./icons";
import { Button, EmptyState, IconButton, InlineNotice, RowButton, SearchField, SegmentedControl, Spinner } from "./ui";
import { DialogSurface } from "./ui/DialogSurface";
import "./PluginPanel.css";

const FR = french({
  title: "Plugins de Codex",
  hint: "Un clic le mentionne dans ton message.",
  view: "Afficher",
  installed: "Installés",
  catalog: "Catalogue",
  reload: "Actualiser",
  loading: "Chargement des plugins…",
  none: "Aucun plugin installé",
  noneHint: "Ceux que tu installes dans Codex arrivent ici.",
  openCatalog: "Voir le catalogue",
  noMatch: (query: string) => `Rien ne correspond à « ${query} ».`,
  app: "App",
  skills: (n: number) => `${n} skill${n > 1 ? "s" : ""}`,
  disabled: "Désactivé",
  unreadable: "Illisible",
  noSkill: "Sans skill",
  noTools: "Outils indisponibles",
  connect: "Connecter",
  connectTo: (name: string) => `Connecter ${name}`,
  connected: "Connectée",
  more: "Afficher la suite",
  failed: "Codex n’a pas pu donner la liste de ses plugins.",
  linkFailed: "La page de connexion ne s’est pas ouverte.",
});

const EN: typeof FR = {
  title: "Codex plugins",
  hint: "Click one to mention it in your message.",
  view: "Show",
  installed: "Installed",
  catalog: "Catalog",
  reload: "Refresh",
  loading: "Loading plugins…",
  none: "No plugin installed",
  noneHint: "The ones you install in Codex show up here.",
  openCatalog: "See the catalog",
  noMatch: (query) => `Nothing matches “${query}”.`,
  app: "App",
  skills: (n) => `${n} skill${n === 1 ? "" : "s"}`,
  disabled: "Disabled",
  unreadable: "Unreadable",
  noSkill: "No skill",
  noTools: "Tools unavailable",
  connect: "Connect",
  connectTo: (name) => `Connect ${name}`,
  connected: "Connected",
  more: "Show more",
  failed: "Codex could not list its plugins.",
  linkFailed: "The connection page did not open.",
};

/** Pourquoi il ne se mentionne pas, en un mot. */
function reason(plugin: PluginCatalogEntry, text: typeof FR) {
  if (!plugin.enabled) return text.disabled;
  if (plugin.detailError) return text.unreadable;
  return plugin.kind === "app" ? text.noTools : text.noSkill;
}

function contents(plugin: PluginCatalogEntry, text: typeof FR) {
  if (plugin.kind === "app") return text.app;
  const servers = plugin.mcpServers?.length ?? 0;
  return [
    text.skills(plugin.skills.length),
    servers > 0 && `${servers} MCP`,
    plugin.version && `v${plugin.version}`,
  ].filter(Boolean).join(" · ");
}

function RowText({ icon, name, about, children }: { icon?: string | null; name: string; about?: string | null; children: ReactNode }) {
  return (
    <>
      <span className="plugin-icon" aria-hidden="true">
        {icon && /^https?:\/\//.test(icon) ? <img src={icon} alt="" /> : <PuzzleIcon size={16} />}
      </span>
      <span className="plugin-text">
        <span>{name}</span>
        {about && <small>{about}</small>}
      </span>
      {children}
    </>
  );
}

export default function PluginPanel({ plugins, loading = false, error = null, socket, projectRoot = "", onReload, onMention, onClose }: {
  plugins: PluginCatalogEntry[];
  loading?: boolean;
  error?: string | null;
  socket?: WebSocket | null;
  projectRoot?: string;
  onReload?: () => void;
  onMention: (name: string) => void;
  onClose: () => void;
}) {
  const text = getResolvedLanguage() === "fr" ? FR : EN;
  const [view, setView] = useState<"installed" | "catalog">("installed");
  const [query, setQuery] = useState("");
  const [linkFailed, setLinkFailed] = useState(false);
  const catalog = useCodexApps(socket, projectRoot);
  const listRef = useRef<HTMLDivElement>(null);

  const reload = () => {
    onReload?.();
    if (view === "catalog") catalog.load();
  };

  // On revient de la page de connexion : la liste dit alors si c'est fait.
  const left = useRef(false);
  const reloadRef = useRef(reload);
  useEffect(() => { reloadRef.current = reload; });
  useEffect(() => {
    const back = () => {
      if (!left.current) return;
      left.current = false;
      reloadRef.current();
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, []);
  const connect = async (url: string) => {
    try {
      await openUrl(url);
      left.current = true;
      setLinkFailed(false);
    } catch {
      setLinkFailed(true);
    }
  };

  const needle = query.trim().toLowerCase();
  const matches = (...words: (string | null | undefined)[]) => words.join(" ").toLowerCase().includes(needle);
  const mine = plugins.filter((plugin) => matches(plugin.displayName, plugin.name, plugin.description));
  const apps = catalog.apps.filter((app) => matches(app.name, app.description));
  const shown = view === "installed" ? mine.length : apps.length;
  const busy = view === "installed" ? loading : catalog.loading;
  const failure = view === "installed" ? error : catalog.error;

  // Taper, Entrée : le premier qui se mentionne. Flèche du bas : la liste.
  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      listRef.current?.querySelector<HTMLElement>("button")?.focus();
    } else if (event.key === "Enter" && view === "installed") {
      // sinon la même touche va à la ligne dans le message, qui a repris le focus
      event.preventDefault();
      const first = mine.find(pluginCanAttach);
      if (first) onMention(first.name);
    }
  };

  return (
    <DialogSurface
      open
      size="l"
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={text.title}
      description={text.hint}
      closeLabel={t("action.close")}
      toolbar={
        <>
          <SegmentedControl
            label={text.view}
            value={view}
            onChange={(next) => {
              setView(next === "catalog" ? "catalog" : "installed");
              if (next === "catalog" && catalog.apps.length === 0 && !catalog.loading) catalog.load();
            }}
            options={[{ value: "installed", label: text.installed }, { value: "catalog", label: text.catalog }]}
          />
          <SearchField
            autoFocus
            value={query}
            placeholder={t("action.search")}
            aria-label={t("action.search")}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onSearchKey}
          />
          <IconButton label={text.reload} title={text.reload} disabled={busy} className={busy ? "is-loading" : undefined} onClick={reload}>
            <RefreshIcon />
          </IconButton>
        </>
      }
    >
      {failure && (
        <InlineNotice tone="error">
          <span>{view === "installed" ? `${text.failed} ${failure}` : failure}</span>
          <Button variant="ghost" size="sm" onClick={view === "installed" ? reload : catalog.retry}>{t("action.retry")}</Button>
        </InlineNotice>
      )}
      {linkFailed && <InlineNotice tone="error">{text.linkFailed}</InlineNotice>}
      <div className="plugin-list" ref={listRef} onKeyDown={moveRowFocus}>
        {view === "installed" && mine.map((plugin) => {
          const about = contents(plugin, text);
          const title = [plugin.description, about].filter(Boolean).join("\n");
          const row = (end: ReactNode) => <RowText icon={plugin.icon} name={plugin.displayName} about={plugin.description || about}>{end}</RowText>;
          return pluginCanAttach(plugin) ? (
            <RowButton key={plugin.id} className="plugin-row" title={title} onClick={() => onMention(plugin.name)}>
              {row(<code>@{plugin.name}</code>)}
            </RowButton>
          ) : (
            <div key={plugin.id} className="plugin-row" data-off title={plugin.detailError || title}>
              {row(<span className="plugin-state">{reason(plugin, text)}</span>)}
            </div>
          );
        })}
        {view === "catalog" && apps.map((app) => (
          <div key={app.id} className="plugin-row" title={app.description ?? undefined}>
            <RowText name={app.name} about={app.description}>
              {app.isAccessible
                ? <span className="plugin-state">{text.connected}</span>
                : app.installUrl && /^https:\/\//i.test(app.installUrl) && (
                  <Button size="sm" aria-label={text.connectTo(app.name)} onClick={() => void connect(app.installUrl!)}>
                    {text.connect}
                    <ArrowUpRightIcon size={12} />
                  </Button>
                )}
            </RowText>
          </div>
        ))}
        {view === "catalog" && !busy && catalog.cursor && (
          <Button variant="ghost" className="plugin-more" onClick={() => catalog.load(catalog.cursor)}>{text.more}</Button>
        )}
        {shown === 0 && busy && <span className="plugin-wait"><Spinner label={text.loading} /></span>}
        {shown === 0 && !busy && !failure && (needle ? (
          <EmptyState title={text.noMatch(query.trim())} />
        ) : view === "installed" && (
          <EmptyState
            title={text.none}
            description={text.noneHint}
            actions={<Button onClick={() => { setView("catalog"); catalog.load(); }}>{text.openCatalog}</Button>}
          />
        ))}
      </div>
    </DialogSurface>
  );
}

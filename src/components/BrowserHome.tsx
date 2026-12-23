// La page de nouvel onglet : ce que l'on a gardé, ce que l'on vient de voir et
// les serveurs qui tournent ici. Le champ de la barre sert aussi à filtrer ; sa
// première rangée dit ce que fera Entrée.
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { RefreshCwIcon } from "lucide-react";
import { french } from "../lib/frenchSpaces";
import { getResolvedLanguage } from "../lib/i18n";
import { addressFrom, matchingLinks, readableAddress, siteOf, type BrowserLink } from "../lib/browserModel";
import { Button, IconButton, RowButton } from "./ui";

export type LocalServer = { port: number; title: string | null };

const SHORT = 8;

const FR = french({
  bookmarks: "Favoris",
  noBookmarks: "L’étoile de la barre d’adresse garde une page ici.",
  import: "Importer de Vivaldi",
  recent: "Récents",
  local: "Serveurs locaux",
  scan: "Chercher de nouveau",
  scanning: "Recherche en cours…",
  noServer: "Aucun serveur ne répond sur cet ordinateur.",
  all: (n: number) => `Tout voir (${n})`,
  less: "Voir moins",
  open: (address: string) => `Ouvrir ${address}`,
  search: (query: string, engine: string) => `Chercher « ${query} » avec ${engine}`,
});
const EN: typeof FR = {
  bookmarks: "Bookmarks",
  noBookmarks: "The star in the address bar keeps a page here.",
  import: "Import from Vivaldi",
  recent: "Recent",
  local: "Local servers",
  scan: "Scan again",
  scanning: "Scanning…",
  noServer: "No server is running on this computer.",
  all: (n) => `Show all (${n})`,
  less: "Show fewer",
  open: (address) => `Open ${address}`,
  search: (query, engine) => `Search “${query}” with ${engine}`,
};

function Row({ title, detail, url, onOpen }: { title: string; detail?: string; url: string; onOpen: (url: string) => void }) {
  return (
    <RowButton className="browser-link" title={url} onClick={() => onOpen(url)}>
      <span className="browser-link-title">{title}</span>
      {detail && detail !== title && <span className="browser-link-where">{detail}</span>}
    </RowButton>
  );
}

function Section({ title, action, empty, children }: { title: string; action?: ReactNode; empty?: string; children?: ReactNode }) {
  return (
    <section className="browser-section" aria-label={title}>
      <div className="browser-section-head"><h2>{title}</h2>{action}</div>
      {empty ? <p>{empty}</p> : children}
    </section>
  );
}

export function BrowserHome({ query, engine, bookmarks, history, servers, importing, onOpen, onScan, onImport, onLeaveUp }: {
  /** Ce qui est écrit dans la barre d'adresse. */
  query: string;
  engine: string;
  bookmarks: BrowserLink[];
  history: BrowserLink[];
  /** `null` : la recherche n'a pas encore répondu. */
  servers: LocalServer[] | null;
  importing: boolean;
  onOpen: (address: string) => void;
  onScan: () => void;
  onImport: () => void;
  /** Flèche haut depuis la première rangée : retour au champ. */
  onLeaveUp: () => void;
}) {
  const s = getResolvedLanguage() === "en" ? EN : FR;
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>({});
  const typed = query.trim();
  const address = addressFrom(typed);

  const local = (servers ?? []).map(({ port, title }) => ({ url: `http://localhost:${port}`, title: title || `localhost:${port}` }));
  const kept = matchingLinks(bookmarks, typed);
  const seen = matchingLinks(history, typed);
  const running = matchingLinks(local, typed);

  const links = (key: string, all: BrowserLink[]) => (
    <>
      {all.slice(0, unfolded[key] ? undefined : SHORT).map((link) => (
        <Row key={link.url} title={link.title || siteOf(link.url)} detail={readableAddress(link.url)} url={link.url} onOpen={onOpen} />
      ))}
      {all.length > SHORT && (
        <Button variant="ghost" size="xs" className="browser-more" aria-expanded={!!unfolded[key]}
          onClick={() => setUnfolded((now) => ({ ...now, [key]: !now[key] }))}>
          {unfolded[key] ? s.less : s.all(all.length)}
        </Button>
      )}
    </>
  );

  function moveBetweenRows(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(".browser-link")];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    if (event.key === "ArrowUp" && at === 0) onLeaveUp();
    else rows[at + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
  }

  return (
    <div className="browser-home" onKeyDown={moveBetweenRows}>
      <div className="browser-home-column">
        {typed && (
          <RowButton className="browser-link" onClick={() => onOpen(typed)}>
            <span className="browser-link-title">{address ? s.open(readableAddress(address)) : s.search(typed, engine)}</span>
            <kbd aria-hidden="true">↵</kbd>
          </RowButton>
        )}
        {(!typed || kept.length > 0) && (
          <Section
            title={s.bookmarks}
            empty={bookmarks.length ? undefined : s.noBookmarks}
            action={!typed && <Button variant="ghost" size="xs" loading={importing} onClick={onImport}>{s.import}</Button>}
          >
            {links("bookmarks", kept)}
          </Section>
        )}
        {seen.length > 0 && <Section title={s.recent}>{links("recent", seen)}</Section>}
        {(!typed || running.length > 0) && (
          <Section
            title={s.local}
            empty={servers === null ? s.scanning : servers.length ? undefined : s.noServer}
            action={!typed && <IconButton size="s" label={s.scan} title={s.scan} onClick={onScan}><RefreshCwIcon /></IconButton>}
          >
            {running.map(({ url, title }) => <Row key={url} title={title} detail={readableAddress(url)} url={url} onOpen={onOpen} />)}
          </Section>
        )}
      </div>
    </div>
  );
}

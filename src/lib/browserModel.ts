// Ce que le navigateur garde d'une fois à l'autre (favoris, récents, onglets,
// moteur de recherche) et la façon dont une adresse s'écrit et se lit. La page
// elle-même vit dans une vue native : voir components/BrowserTab.tsx.
import { fold } from "./fileSearch";

export type BrowserLink = { url: string; title: string; ts: number };
export type BrowserSearchEngine = { name: string; template: string };
export type BrowserPage = {
  id: string;
  /** Nom de la vue native. */
  label: string;
  /** Titre de la page ; vide tant que rien n'est ouvert. */
  title: string;
  url: string | null;
  /** Ce qui est écrit dans la barre d'adresse. */
  input: string;
};
export type BrowserSession = { tabs: BrowserPage[]; activeTabId: string };

const BOOKMARKS_KEY = "atelier-studio.browser.bookmarks";
const HISTORY_KEY = "atelier-studio.browser.history";
const SESSION_KEY = "atelier-studio.browser.session";
const SEARCH_KEY = "atelier-studio.browser.search";
const MAX_BOOKMARKS = 200;
const MAX_HISTORY = 80;
export const MAX_TABS = 12;
const TERMS = "{searchTerms}";
const GOOGLE: BrowserSearchEngine = { name: "Google", template: `https://www.google.com/search?q=${TERMS}` };

function readJson(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; }
}

function readLinks(key: string, max: number): BrowserLink[] {
  const raw = readJson(key);
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is BrowserLink =>
    typeof item?.url === "string" && typeof item?.title === "string" && typeof item?.ts === "number").slice(0, max);
}

export const readBookmarks = () => readLinks(BOOKMARKS_KEY, MAX_BOOKMARKS);
export const readHistory = () => readLinks(HISTORY_KEY, MAX_HISTORY);
export const writeBookmarks = (links: BrowserLink[]) => localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(links));
export const writeHistory = (links: BrowserLink[]) => localStorage.setItem(HISTORY_KEY, JSON.stringify(links));

/** `added` d'abord, sans doublon d'adresse. */
export function mergeBookmarks(added: BrowserLink[], current: BrowserLink[]): BrowserLink[] {
  const seen = new Set<string>();
  return [...added, ...current]
    .filter(({ url }) => !seen.has(url) && Boolean(seen.add(url)))
    .slice(0, MAX_BOOKMARKS);
}

/** Une même page, que l'adresse ait été tapée courte ou complétée par le site
 *  (`nsidc.org`, `https://www.nsidc.org/`). Une ancre ne change pas de page, un
 *  chemin d'application (`#/…`) si. */
export function samePage(a: string, b: string): boolean {
  if (a === b) return true;
  const key = (url: string) => {
    try {
      const { search, hash } = new URL(url);
      return `${readableAddress(url)}${search}${/^#[/!]/.test(hash) ? hash : ""}`;
    } catch {
      return url;
    }
  };
  return key(a) === key(b);
}

/** La page que l'on vient d'ouvrir passe en tête. */
export function visit(history: BrowserLink[], url: string, title: string, ts: number): BrowserLink[] {
  return [{ url, title, ts }, ...history.filter((item) => !samePage(item.url, url))].slice(0, MAX_HISTORY);
}

/** Le vrai titre arrive après la page : il remplace le nom du site. */
export function retitle(links: BrowserLink[], url: string, title: string): BrowserLink[] {
  return links.some((item) => item.url === url && item.title !== title)
    ? links.map((item) => (item.url === url ? { ...item, title } : item))
    : links;
}

export function readSearchEngine(): BrowserSearchEngine {
  const raw = readJson(SEARCH_KEY) as Partial<BrowserSearchEngine> | null;
  return typeof raw?.name === "string" && typeof raw.template === "string" && raw.template.includes(TERMS)
    ? { name: raw.name || GOOGLE.name, template: raw.template }
    : GOOGLE;
}

export const writeSearchEngine = (engine: BrowserSearchEngine) =>
  localStorage.setItem(SEARCH_KEY, JSON.stringify(engine));

export function newPage(seed: Partial<BrowserPage> = {}): BrowserPage {
  const id = seed.id && /^[a-zA-Z0-9_-]{8,80}$/.test(seed.id) ? seed.id : crypto.randomUUID();
  const url = seed.url || null;
  return {
    id,
    label: seed.label && /^embedded-browser-[a-zA-Z0-9_-]{8,96}$/.test(seed.label)
      ? seed.label
      : `embedded-browser-${id.replace(/-/g, "")}`,
    title: url ? seed.title || siteOf(url) : "",
    url,
    input: seed.input || url || "",
  };
}

export function readSession(): BrowserSession {
  const raw = readJson(SESSION_KEY) as { tabs?: unknown; activeTabId?: unknown } | null;
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  const saved = Array.isArray(raw?.tabs) ? raw.tabs : [];
  const tabs = saved
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .slice(0, MAX_TABS)
    .map((item) => newPage({
      id: text(item.id), label: text(item.label), title: text(item.title), url: text(item.url), input: text(item.input),
    }));
  if (tabs.length === 0) tabs.push(newPage());
  const active = tabs.find((tab) => tab.id === raw?.activeTabId) ?? tabs[0];
  return { tabs, activeTabId: active.id };
}

export const writeSession = (session: BrowserSession) =>
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));

const LOCAL = /^(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(:\d+)?([/?#]|$)/i;
const NUMERIC = /^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#]|$)/;
const NAMED = /^([\w-]+\.)+[a-z]{2,}(:\d+)?([/?#]|$)/i;

/** L'adresse que désigne ce qui est écrit, ou `null` : c'est une recherche. */
export function addressFrom(raw: string): string | null {
  const text = raw.trim();
  if (!text || /\s/.test(text)) return null;
  if (/^https?:\/\//i.test(text)) return text;
  if (LOCAL.test(text) || NUMERIC.test(text)) return `http://${text}`;
  return NAMED.test(text) ? `https://${text}` : null;
}

export function searchUrl(engine: BrowserSearchEngine, query: string): string {
  return engine.template.replace(TERMS, encodeURIComponent(query.trim()));
}

/** Le site : `nsidc.org`, `localhost:8888`. */
export function siteOf(url: string): string {
  try { return new URL(url).host.replace(/^www\./, "") || url; } catch { return url; }
}

/** L'adresse telle qu'on la lit : ni protocole, ni « www. », ni paramètres. */
export function readableAddress(url: string): string {
  try {
    const { host, pathname } = new URL(url);
    let path = pathname.replace(/\/$/, "");
    try { path = decodeURI(path); } catch { /* chemin mal codé : tel quel */ }
    return `${host.replace(/^www\./, "")}${path}` || url;
  } catch {
    return url;
  }
}

/** Les liens où chaque mot tapé se retrouve, dans le titre ou dans l'adresse. */
export function matchingLinks<T extends { url: string; title: string }>(links: T[], query: string): T[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return links;
  return links.filter((link) => {
    const text = fold(`${link.title} ${readableAddress(link.url)}`);
    return words.every((word) => text.includes(word));
  });
}

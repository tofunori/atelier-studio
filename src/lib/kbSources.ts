// Cache global des sources de la base de connaissances (plan 049 T3).
// La bibliothèque est globale à l'app (pas liée à un thread) : un petit store
// module-level alimenté par les événements fenêtre relayés depuis App
// (`kb-sources`, `kb-source-added`), lu via useSyncExternalStore.
import { wsSend } from "./wsBus";

export type KbSource = {
  id: string;
  kind: string; // file | pdf | web | note (T6+: folder, youtube, zotero)
  title: string;
  origin: string | null;
  chars: number;
  addedAt: string;
  updatedAt: string;
  meta?: Record<string, unknown>;
  /** plan 051 : organisation */
  collections?: string[];
  archived?: boolean;
};

// Liaison d'attache d'une conversation (partagée picker/panneau, plan 050).
export type KbBinding = {
  attached: string[];
  fullContent: string[];
  onChange: (next: { kbSourceIds: string[]; kbFullContent: string[] }) => void;
};

export type KbCollection = { slug: string; title: string };

let sources: KbSource[] = [];
let collections: KbCollection[] = [];
let archived: { count: number; sources: KbSource[] } = { count: 0, sources: [] };
let loaded = false;
const listeners = new Set<() => void>();

// Signal d'ouverture du picker : la pilule agrégée (et tout autre déclencheur
// externe) ouvre le popover sans dépendance de props à travers le composer.
const openPickerListeners = new Set<() => void>();
export function onOpenKbPicker(listener: () => void): () => void {
  openPickerListeners.add(listener);
  return () => openPickerListeners.delete(listener);
}
export function openKbPicker() {
  for (const listener of [...openPickerListeners]) listener();
}

function emit() {
  for (const listener of [...listeners]) listener();
}

export function kbSourcesSnapshot(): KbSource[] {
  return sources;
}

export function kbCollectionsSnapshot(): KbCollection[] {
  return collections;
}

export function kbArchivedSnapshot(): { count: number; sources: KbSource[] } {
  return archived;
}

export function kbSourcesLoaded(): boolean {
  return loaded;
}

export function subscribeKbSources(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let fetchedAt = 0;
const KB_LIST_TTL_MS = 30_000;
const KB_LIST_IN_FLIGHT_MS = 5_000;
let requestedAt: number | null = null;
let waitingForConnection = false;

/** Un même catalogue pour toutes les citations, y compris pendant la
 * première réponse. Une requête perdue ne bloque pas les suivantes. */
export function requestKbSources(opts: { force?: boolean } = {}): void {
  const now = Date.now();
  if (!opts.force) {
    if (loaded && now >= fetchedAt && now - fetchedAt < KB_LIST_TTL_MS) return;
    if (requestedAt !== null && now >= requestedAt && now - requestedAt < KB_LIST_IN_FLIGHT_MS) return;
  }
  requestedAt = now;
  waitingForConnection = !wsSend({ type: "kbList" });
  if (waitingForConnection) requestedAt = null;
}

/** Ne pas attendre l'expiration d'une demande sur l'ancienne connexion. */
export function resumeKbSources(): void {
  if (waitingForConnection || requestedAt !== null) requestKbSources({ force: true });
}

// test seulement : remet le cache à zéro entre deux cas
export function resetKbSourcesForTests(): void {
  sources = [];
  collections = [];
  archived = { count: 0, sources: [] };
  loaded = false;
  fetchedAt = 0;
  requestedAt = null;
  waitingForConnection = false;
}

if (typeof window !== "undefined") {
  window.addEventListener("kb-sources", (e) => {
    const detail = (e as CustomEvent).detail as
      | KbSource[]
      | { sources?: KbSource[]; collections?: KbCollection[]; archivedCount?: number; archivedSources?: KbSource[] };
    // deux formes : tableau (héritage/tests) ou payload complet du backend
    const payload = Array.isArray(detail) ? { sources: detail } : detail;
    if (!payload || !Array.isArray(payload.sources)) return;
    sources = payload.sources;
    collections = Array.isArray(payload.collections) ? payload.collections : collections;
    archived = {
      count: typeof payload.archivedCount === "number" ? payload.archivedCount : archived.count,
      sources: Array.isArray(payload.archivedSources) ? payload.archivedSources : archived.sources,
    };
    loaded = true;
    requestedAt = null;
    waitingForConnection = false;
    fetchedAt = Date.now();
    emit();
  });
  // après un épinglage réussi (browser, picker), la liste est rafraîchie
  window.addEventListener("kb-source-added", (e) => {
    const detail = (e as CustomEvent).detail as { ok?: boolean } | undefined;
    if (detail?.ok) requestKbSources({ force: true });
  });
}

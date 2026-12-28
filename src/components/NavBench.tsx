// NavBench (plan 024) — banc de captures DÉTERMINISTES de la colonne de gauche.
// Monté par main.tsx sur #navbench[-état][-rail][-light] ; jamais dans le
// parcours normal (chunk lazy). Le banc rend la VRAIE colonne dans son VRAI
// cadre avec des fixtures figées : aucun serveur requis.
// États : rich (défaut) · empty · unscoped · coord. « -rail » : repliée.
import { useEffect, useState } from "react";
import "../styles/tokens.css";
import "../styles/primitives.css";
import "../App.css";
import Sidebar, { type SideActions } from "./Sidebar";
import type { RailInboxProps } from "./RailInbox";
import WorkspaceShell from "./shell/WorkspaceShell";
import type { RailSignal } from "../lib/railSignalLabel";
import type { Thread } from "../lib/ws";

const PROJ = "/Users/tofunori/Documents/these-albedo";
const OTHER = "/Users/tofunori/Documents/manuscrit-ch1";

// horodatages relatifs au chargement : buckets stables pour une capture
const NOW = Date.now();
const hoursAgo = (n: number) => new Date(NOW - n * 3_600_000).toISOString();
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

function th(partial: Partial<Thread> & { id: string; title: string }): Thread {
  return {
    projectRoot: PROJ, provider: "claude", sessionId: "s-" + partial.id,
    status: "idle", updatedAt: hoursAgo(1), ...partial,
  };
}

const RICH: Thread[] = [
  th({ id: "run", title: "Analyse tendance albédo 2000–2025", status: "running", updatedAt: hoursAgo(0.1) }),
  th({ id: "a", title: "Rewrap figure 3 — albédo saisonnier", updatedAt: hoursAgo(1) }),
  th({ id: "b", title: "Extraction GEE MOD10A1 (2024)", provider: "codex", updatedAt: hoursAgo(3) }),
  th({ id: "c", title: "Méthodologie — forçage aérosols", updatedAt: daysAgo(1.1) }),
  th({ id: "d", title: "Relecture chapitre 3", updatedAt: daysAgo(1.3) }),
  th({ id: "e", title: "Validation Williamson & Menounos", provider: "codex", updatedAt: daysAgo(3) }),
  th({ id: "f", title: "Carte régions RGI — popups", updatedAt: daysAgo(5) }),
  th({ id: "g", title: "Sensibilité gf_dyn : notes", updatedAt: daysAgo(12) }),
  th({ id: "h", title: "Nettoyage DuckDB par région", updatedAt: daysAgo(20) }),
  th({ id: "i", title: "Bibliographie feux de forêt", updatedAt: daysAgo(30) }),
  th({ id: "x1", title: "Chat d'un autre projet", projectRoot: OTHER, updatedAt: hoursAgo(2) }),
];

const UNSCOPED: Thread[] = [
  th({ id: "u1", title: "Idées de titres pour l'article", projectRoot: "", updatedAt: hoursAgo(2) }),
  th({ id: "u2", title: "Question stats — modèles mixtes", projectRoot: "", provider: "codex", updatedAt: daysAgo(2) }),
  th({ id: "u3", title: "Brouillon courriel direction", projectRoot: "", updatedAt: daysAgo(9) }),
];

// coordinateur et fils (2026-11-09) : une conversation et les fils qu'elle a
// lancés, rangés dessous avec leur état
const fil = (id: string, title: string, minutes: number, over: Partial<Thread> = {}) => th({
  id, title, provider: "codex", updatedAt: hoursAgo(minutes / 60),
  agentLink: { parentThreadId: "coord", role: "thread", access: "read_write", createdAt: hoursAgo(1 - minutes / 600),
    createdBy: "user", autoDeliveryLimit: 4, autoDeliveryUsed: 0, paused: false },
  delegue: { fil: true, par: "agent" },
  ...over,
});
const COORD: Thread[] = [
  th({ id: "coord", title: "Réviser le chapitre 2", updatedAt: hoursAgo(0.05) }),
  fil("fa", "Résumé · resserrer", 1, { status: "running" }),
  fil("fb", "§2.3 · ajouter Box 2017", 2, { rapportA: hoursAgo(0.02) }),
  fil("fc", "Discussion · reformuler", 3),
  th({ id: "a", title: "Rewrap figure 3 — albédo saisonnier", updatedAt: hoursAgo(1) }),
  th({ id: "b", title: "Extraction GEE MOD10A1 (2024)", provider: "codex", updatedAt: hoursAgo(3) }),
  th({ id: "spec", title: "Préparer les figures", updatedAt: daysAgo(1.2) }),
  th({ id: "sp1", title: "Code · Dépôt", provider: "claude", updatedAt: daysAgo(1.2),
    agentLink: { parentThreadId: "spec", role: "specialist", access: "read_write", createdAt: daysAgo(1.2),
      createdBy: "user", autoDeliveryLimit: 4, autoDeliveryUsed: 0, paused: false },
    delegue: { specialisteId: "code", par: "agent" }, rapportA: daysAgo(1.2) }),
  th({ id: "c", title: "Méthodologie — forçage aérosols", updatedAt: daysAgo(1.4) }),
];

const nothing = () => {};
/** Le banc montre, il n'agit pas : toute action est un geste sans effet. */
const ACTIONS = new Proxy({} as SideActions, { get: () => nothing });

type BenchState = {
  activeProject: string | null;
  threads: Thread[];
  activeId: string | null;
  favorites: string[];
  signals: Record<string, RailSignal>;
};

const STATES: Record<string, BenchState> = {
  // projet actif, dix chats : en cours, en attente, non lu, épinglés
  rich: {
    activeProject: PROJ,
    threads: RICH,
    activeId: "a",
    favorites: ["c", "e"],
    signals: { run: "run", b: "unread", d: "wait" },
  },
  // projet sans chat
  empty: {
    activeProject: PROJ,
    threads: [th({ id: "x1", title: "Chat d'un autre projet", projectRoot: OTHER })],
    activeId: null,
    favorites: [],
    signals: {},
  },
  // un chat et ceux qu'il a lancés, dessous
  coord: {
    activeProject: PROJ,
    threads: COORD,
    activeId: "coord",
    favorites: [],
    signals: { fa: "run", fb: "unread" },
  },
  // chats sans projet
  unscoped: {
    activeProject: null,
    threads: [...UNSCOPED, RICH[1]],
    activeId: "u1",
    favorites: ["u2"],
    signals: {},
  },
};

export function NavBench() {
  const hash = window.location.hash;
  const light = hash.includes("-light");
  const [dragging, setDragging] = useState(false);
  const state = STATES[Object.keys(STATES).find((k) => hash.includes(`-${k}`)) ?? "rich"];
  const unread = new Set(Object.keys(state.signals).filter((id) => state.signals[id] === "unread"));
  const inbox: RailInboxProps = {
    signals: state.signals, threads: state.threads, attention: {}, unread, activeId: state.activeId,
    onOpen: nothing, onMarkAllRead: nothing,
  };

  useEffect(() => {
    if (light) document.documentElement.setAttribute("data-theme", "light");
    return () => document.documentElement.removeAttribute("data-theme");
  }, [light]);

  return (
    <WorkspaceShell
      topBar={<div className="topbar" />}
      sideOpen={!hash.includes("-rail")}
      dragging={dragging}
      onDraggingChange={setDragging}
      side={
        <Sidebar
          projects={[PROJ, OTHER]}
          projMeta={{ [PROJ]: { color: "#7aa2f7", label: "icon:mountain" }, [OTHER]: { color: "#98c379" } }}
          threads={state.threads}
          unread={unread}
          signals={{ threads: state.signals, notes: {} }}
          inbox={inbox}
          favorites={state.favorites}
          threadOrder="recent"
          activeProject={state.activeProject}
          activeId={state.activeId}
          activeView="chats"
          linkProviders={[{ id: "claude", label: "Claude" }, { id: "codex", label: "Codex" }]}
          actions={ACTIONS}
        />
      }
    >
      <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center",
        borderRadius: "var(--radius-surface)", background: "var(--bg)", color: "var(--text-disabled)", fontSize: "var(--fs-m)" }}>
        surface de travail (hors banc)
      </div>
    </WorkspaceShell>
  );
}

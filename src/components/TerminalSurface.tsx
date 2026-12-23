// TerminalSurface — les terminaux du projet, sous une seule barre : un onglet
// chacun, un seul à l'écran, ou tous côte à côte, ou l'un sous l'autre.
import { useEffect, useRef, useState } from "react";
import { Columns2Icon, PlusIcon, Rows2Icon } from "lucide-react";
import { isDiscussionContext } from "../lib/discussions";
import { french } from "../lib/frenchSpaces";
import { getResolvedLanguage } from "../lib/i18n";
import { terminalShortcutLabel, type TerminalShortcut } from "../lib/terminalShortcuts";
import { wsSend } from "../lib/wsBus";
import Terminal from "./Terminal";
import { IconButton } from "./ui";
import { BarGap, SurfaceBar } from "./ui/SurfaceBar";
import { SurfaceTabs } from "./ui/SurfaceTabs";
import "./TerminalSurface.css";

const FR = french({
  terminals: "Terminaux",
  name: (n: number) => `Terminal ${n}`,
  close: (name: string) => `Fermer ${name}`,
  add: "Nouveau terminal",
  cols: "Côte à côte",
  rows: "L’un sous l’autre",
});
const EN: typeof FR = {
  terminals: "Terminals",
  name: (n) => `Terminal ${n}`,
  close: (name) => `Close ${name}`,
  add: "New terminal",
  cols: "Side by side",
  rows: "Stacked",
};

type Term = { id: string; n: number };
type Layout = "single" | "cols" | "rows";

export default function TerminalSurface(p: {
  ws: WebSocket | null;
  cwd: string;
  visible: boolean;
  bootstrapCommand?: string | null;
  onBootstrapHandled?: () => void;
}) {
  const s = getResolvedLanguage() === "en" ? EN : FR;
  const [terms, setTerms] = useState<Term[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [layout, setLayout] = useState<Layout>("single");
  const readyTerms = useRef(new Set<string>());
  const bootstrapRef = useRef(p.bootstrapCommand);
  const handledRef = useRef(p.onBootstrapHandled);
  useEffect(() => { bootstrapRef.current = p.bootstrapCommand; }, [p.bootstrapCommand]);
  useEffect(() => { handledRef.current = p.onBootstrapHandled; }, [p.onBootstrapHandled]);

  function runBootstrap(termId: string) {
    const command = bootstrapRef.current;
    if (!command || !readyTerms.current.has(termId)) return;
    bootstrapRef.current = null;
    window.setTimeout(() => {
      wsSend({ type: "termInput", termId, data: `${command}\r` });
      handledRef.current?.();
    }, 120);
  }

  useEffect(() => {
    if (p.visible && activeId) runBootstrap(activeId);
  }, [p.visible, p.bootstrapCommand, activeId]);

  function addTerm() {
    const term = { id: crypto.randomUUID(), n: Math.max(0, ...terms.map(({ n }) => n)) + 1 };
    setTerms((list) => [...list, term]);
    setActiveId(term.id);
  }

  // premier affichage : créer Terminal 1 (garde anti-double StrictMode)
  const booted = useRef(false);
  useEffect(() => {
    if (!p.visible || booted.current) return;
    booted.current = true;
    addTerm();
  }, [p.visible]);

  /** Le voisin prend la suite ; le dernier fermé laisse un terminal neuf. */
  function closeTerm(termId: string) {
    wsSend({ type: "termClose", termId });
    readyTerms.current.delete(termId);
    const index = terms.findIndex(({ id }) => id === termId);
    const left = terms.filter(({ id }) => id !== termId);
    const next = left.length > 0 ? left : [{ id: crypto.randomUUID(), n: 1 }];
    setTerms(next);
    if (termId === activeId) setActiveId(next[Math.min(Math.max(index, 0), next.length - 1)].id);
    if (next.length < 2) setLayout("single");
  }

  /** Le même geste partage la surface et la rend au terminal actif. */
  function split(direction: "cols" | "rows") {
    if (terms.length < 2) addTerm();
    setLayout((current) => (current === direction ? "single" : direction));
  }

  function runShortcut(termId: string, shortcut: TerminalShortcut) {
    const index = terms.findIndex((term) => term.id === termId);
    const step = (by: number) => {
      if (terms.length) setActiveId(terms[(index + by + terms.length) % terms.length].id);
    };
    switch (shortcut.kind) {
      case "new-tab": addTerm(); break;
      case "close-tab": closeTerm(termId); break;
      case "select-tab": {
        const target = terms[shortcut.index];
        if (target) setActiveId(target.id);
        break;
      }
      case "previous-tab": step(-1); break;
      case "next-tab": step(1); break;
      case "split-vertical": split("cols"); break;
      case "split-horizontal": split("rows"); break;
    }
  }

  const splits = [
    { layout: "cols", kind: "split-vertical", icon: <Columns2Icon /> },
    { layout: "rows", kind: "split-horizontal", icon: <Rows2Icon /> },
  ] as const;

  return (
    <div className="term-surface" style={{ display: p.visible ? "flex" : "none" }}>
      <SurfaceBar>
        <SurfaceTabs
          label={s.terminals}
          tabs={terms.map(({ id, n }) => ({
            id,
            label: s.name(n),
            tabId: `term-tab-${id}`,
            panelId: `term-panel-${id}`,
            close: { label: s.close(s.name(n)), onClose: () => closeTerm(id) },
          }))}
          active={activeId ?? ""}
          onActivate={setActiveId}
        />
        <IconButton label={s.add} title={`${s.add} (${terminalShortcutLabel("new-tab")})`} onClick={addTerm}>
          <PlusIcon />
        </IconButton>
        <BarGap />
        {splits.map(({ layout: value, kind, icon }) => (
          <IconButton
            key={value}
            aria-pressed={layout === value}
            label={s[value]}
            title={`${s[value]} (${terminalShortcutLabel(kind)})`}
            onClick={() => split(value)}
          >
            {icon}
          </IconButton>
        ))}
      </SurfaceBar>
      <div className={`term-grid ${layout}`}>
        {terms.map(({ id }) => {
          const active = activeId === id;
          return (
            <div
              key={id}
              id={`term-panel-${id}`}
              role="tabpanel"
              aria-labelledby={`term-tab-${id}`}
              className={active ? "term-cell focus" : "term-cell"}
              style={{ display: layout === "single" && !active ? "none" : "block" }}
              onFocusCapture={() => setActiveId(id)}
            >
              <Terminal
                termId={id}
                cwd={isDiscussionContext(p.cwd) ? "" : p.cwd}
                ws={p.ws}
                visible={p.visible && (layout !== "single" || active)}
                active={active}
                onShortcut={runShortcut}
                onReady={(termId) => {
                  readyTerms.current.add(termId);
                  runBootstrap(termId);
                }}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

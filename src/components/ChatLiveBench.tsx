// Fil piloté (#chatlive[-light][?vue=detaille]) : le vrai magasin d'événements, le vrai
// lissage et la vraie timeline, nourris par l'essai à travers `window.__fil`
// au lieu d'un serveur. Le défilement ne se vérifie pas dans jsdom, qui n'a
// pas de mise en page : tests/visual/chat-defilement.spec.ts joue ici les
// gestes d'un lecteur pendant qu'une réponse s'écrit.
import { useEffect, useState } from "react";
import ThreadChat from "./ThreadChat";
import type { AgentEvent, GrantId, PermissionGrants } from "../lib/ws";
import type { ProviderInfo } from "../lib/providers";
import type { TranscriptView } from "../lib/settings";
import { createThreadEventStore } from "../lib/threadEventStore";
import { createStreamCoalescer, STREAM_COALESCE_KINDS } from "../lib/streamCoalesce";
import { reduceHarnessEvents } from "../lib/harnessEvents";
import { applyAgentTranscript } from "../lib/historyReceiver";

type Voile = "atelier" | "plein" | null;
export type FilPilote = {
  /** Ouvre une conversation avec son historique (et son chrono, si elle travaille). */
  ouvrir(id: string, events: AgentEvent[], depuis?: number | null): void;
  /** Un événement du serveur, par le même chemin que dans App. */
  recevoir(...events: AgentEvent[]): void;
  /** Remplace le transcript d'un sous-agent comme une réponse agentHistory. */
  agent(id: string, revision: string, events: AgentEvent[]): void;
  /** Démarre (`Date.now()`) ou arrête (`null`) le chrono du tour. */
  enCours(depuis: number | null): void;
  /** Panneau replié (aucune mesure) ou galerie plein écran par-dessus. */
  couvrir(voile: Voile): void;
  /** Ce que le chat permet déjà ; le cadenas l'y retire, comme le serveur. */
  accorder(accords: PermissionGrants): void;
};
declare global { interface Window { __fil?: FilPilote } }

const noop = () => {};
const PROVIDERS: ProviderInfo[] = [{
  id: "claude", label: "Claude Code", kind: "cli", version: "2.1.0", ok: true,
  models: ["claude-opus-5-6"], defaultModel: "claude-opus-5-6", efforts: ["low", "medium", "high"],
  capabilities: {
    resume: true, steering: true, queue: true, goals: false, tools: true,
    toolOutput: true, permissions: true, permissionModes: ["default", "acceptEdits", "plan", "auto", "bypassPermissions"],
  },
}];

const store = createThreadEventStore();
const appliquer = (id: string, batch: AgentEvent[]) => store.update((prev) => {
  const next = reduceHarnessEvents(prev[id] ?? [], batch);
  return next === prev[id] ? prev : { ...prev, [id]: next };
});
const lissage = createStreamCoalescer(
  (id, event) => appliquer(id, [event]), undefined, undefined, undefined, appliquer,
);

const sans = (accords: PermissionGrants, retire: GrantId): PermissionGrants => Object.fromEntries(
  Object.entries(accords).map(([agent, gardes]) => [agent, {
    rules: gardes?.rules?.filter((regle) => !("rule" in retire && retire.rule === regle)),
    directories: gardes?.directories?.filter((dossier) => !("directory" in retire && retire.directory === dossier)),
  }]),
);

const vueDemandee = () => (/[?&]vue=(\w+)/u.exec(window.location.hash)?.[1] ?? "normal") as TranscriptView;

export function ChatLiveBench() {
  const [fil, setFil] = useState<string | null>(null);
  const [depuis, setDepuis] = useState<number | null>(null);
  const [voile, couvrir] = useState<Voile>(null);
  const [accords, setAccords] = useState<PermissionGrants>();
  useEffect(() => {
    if (window.location.hash.includes("-light")) document.documentElement.setAttribute("data-theme", "light");
    let actif: string | null = null;
    const revisions = new Map<string, string>();
    window.__fil = {
      agent(agentThreadId, revision, events) {
        applyAgentTranscript({ agentThreadId, revision, events }, revisions, store);
      },
      ouvrir(id, events, since = null) {
        actif = id;
        store.update((prev) => ({ ...prev, [id]: events }));
        setFil(id);
        setDepuis(since);
      },
      recevoir(...events) {
        const id = actif;
        if (!id) return;
        for (const event of events) {
          if (STREAM_COALESCE_KINDS.has(event.kind)) { lissage.push(id, event); continue; }
          lissage.flush(id);
          appliquer(id, [event]);
        }
      },
      enCours: setDepuis,
      couvrir,
      accorder: setAccords,
    };
    return () => { delete window.__fil; document.documentElement.removeAttribute("data-theme"); };
  }, []);
  return (
    // le panneau du chat, comme dans l'app : c'est lui qui porte les voiles
    <div data-panel-id="chat" style={{ height: "100vh", display: voile === "atelier" ? "none" : "flex", flexDirection: "column", background: "var(--bg)", color: "var(--text-primary)" }}>
      <ThreadChat
        paneHidden={voile !== null}
        eventStore={store}
        threadPins={undefined}
        setPins={noop}
        threadId={fil}
        threadTitle="Fil piloté"
        threadProvider="claude"
        permissionGrants={accords}
        onForgetGrant={(accord) => setAccords((prev) => prev && sans(prev, accord))}
        workingSince={depuis}
        commands={[]} files={[]} recentFiles={[]} zoteroItems={[]}
        injectText={null} onInjected={noop}
        attachments={[]} onRemoveAttachment={noop}
        onQuote={noop} onPasteImage={noop} onPasteText={noop} onStop={noop}
        layout={voile === "atelier" ? "atelier" : "chat"} onToggleExpand={noop}
        usage={null}
        onRevert={noop} onFork={noop} onEditSend={noop}
        onNewChat={noop} onOpenProject={noop}
        highlights={[]}
        defaults={{ defaultProvider: "claude", defaultModel: {}, defaultEffort: {}, defaultPermissionMode: "acceptEdits",
          transcriptView: vueDemandee() }}
        providers={PROVIDERS}
        onStylePin={noop} onTogglePin={noop}
        disabled={false}
        onSubmit={noop} onGoal={noop}
      />
    </div>
  );
}

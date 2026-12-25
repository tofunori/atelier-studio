import { useOpenChatTabs } from "../hooks/useOpenChatTabs";
import { useState } from "react";
import { createPortal } from "react-dom";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import TopBar from "./TopBar";
import { ChatHeader } from "./chat/ChatHeader";
import { useChatHeaderHost } from "./ChatHeaderSlot";
import { Button } from "./ui";
import type { Surface } from "./surfaces";

export function TopBarBench() {
  const [layout, setLayout] = useState<"chat" | "split" | "atelier">("split");
  const [sidebar, setSidebar] = useState(true);
  const [active, setActive] = useState<string | null>("a");
  // surfaces vivantes : le lanceur de la barre (2026-11-01) se vérifie au clic
  const [surface, setSurface] = useState<Surface>("atelier");
  const [ide, setIde] = useState(true);
  const [explorer, setExplorer] = useState(false);
  const host = useChatHeaderHost();
  const chats = [{id:"a",title:"Analyse albédo"},{id:"b",title:"Données Copernicus"},{id:"c",title:"Discussion et conclusions du chapitre"}];
  const chatTabs = useOpenChatTabs("/bench-chats", active, chats);
  const noop = () => {};
  // #wsbench-topbar-many : beaucoup de documents, les onglets doivent se
  // compresser comme dans un navigateur au lieu de déborder
  const many = window.location.hash.includes("-many");
  const docTabs = many
    ? ["supplementary.tex", "supplementary.tex — PDF", "results_en.tex", "methods_en.tex", "results_en.tex — PDF", "introduction_en.tex", "discussion_en.tex"]
        .map((title, index) => ({ id: `d${index}`, title, kind: "document" as const }))
    : [{id:"pdf",title:"main_ngeo.pdf",kind:"document" as const},{id:"tex",title:"discussion_en.tex",kind:"document" as const}];
  return <>
    <TopBar activeProject="/Chapitre1-Albedo"
      layout={layout} onSetLayout={setLayout}
      onOpenPalette={noop} onQuickAsk={noop} activeSurface={surface} showAtelier={layout !== "chat"}
      showExplorer={explorer} onToggleExplorer={() => setExplorer(!explorer)} onToggleAnnots={noop}
      onSelectSurface={(next) => { setSurface(next); setIde(false); }} onSelectIde={() => setIde(true)} ideActive={ide}
      tabs={docTabs}
      activeTab={!ide ? null : many ? "d4" : "tex"} onSelectTab={() => setIde(true)} onCloseTab={noop}
      chatTabControls={{openChats:chatTabs.openChats,pinnedIds:chatTabs.pinnedIds,onTogglePin:chatTabs.togglePin,onClose:ids=>setActive(chatTabs.close(ids))}}
      chatTabActions={{ onRename: noop, transcriptView: "normal", onTranscriptViewChange: noop,
        linkedFor: (id) => id === "a" ? [{ id: "kimi-1", provider: "Kimi", title: "Analyse initiale", paused: false, direction: "parent" }] : [] }}
      chats={chats} activeChatId={active} onSelectChat={setActive} onNewChat={noop} />
    {host && createPortal(<ChatHeader compact title={chats.find(chat => chat.id === active)?.title ?? ""}
      provider="codex" projectName="Chapitre1-Albedo" status={null} onTranscriptViewChange={noop}
      linkedAgents={[{ id: "kimi-1", provider: "Kimi", title: "Analyse initiale", paused: false, direction: "parent" }]} />, host)}
    <div className="app-row">
      <div style={{width:sidebar ? 300 : 48,flexShrink:0}}>
        <Button onClick={() => setSidebar(!sidebar)}>Sidebar</Button>
      </div>
      <div className="main-card">
        <PanelGroup direction="horizontal" className="app">
          <Panel id="chat" order={1} defaultSize={50} minSize={layout === "atelier" ? 0 : 30} style={{display:layout === "atelier" ? "none" : undefined}}>
            <p>Chat : {active}</p>
          </Panel>
          {layout !== "chat" && <><PanelResizeHandle id="chat-atelier-divider" className={layout === "atelier" ? "handle handle-idle" : "handle"} />
            <Panel id="atelier" order={2} minSize={20}><p>Discussion</p></Panel></>}
        </PanelGroup>
      </div>
    </div>
  </>;
}

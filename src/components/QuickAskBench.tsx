// Banc visuel déterministe de la question rapide. Activé uniquement par
// VITE_VISUAL_BENCH=1 + #qabench; aucun sidecar requis.
import "../styles/tokens.css";
import "../styles/primitives.css";
import "../styles/shadcn.css";
import "../App.css";
import QuickAsk from "./QuickAsk";
import type { ProviderInfo } from "../lib/providers";

const PROVIDERS: ProviderInfo[] = [
  { id: "claude", label: "Claude", kind: "cli", version: "5", ok: true, defaultModel: "claude-fable-5", models: ["claude-fable-5", "claude-opus-4-8", "claude-sonnet-5", "claude-haiku-4-5-20251001"], efforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "codex", label: "Codex", kind: "cli", version: "0.145", ok: true, defaultModel: "gpt-5.5", models: ["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5", "gpt-5.1-codex-max", "gpt-5.1-codex"], efforts: ["low", "medium", "high", "xhigh", "max"] },
  { id: "opencode", label: "OpenCode", kind: "cli", version: "1.19", ok: true, defaultModel: "glm-5.3", models: ["glm-5.3", "glm-5.3-flash"], efforts: ["low", "medium", "high"] },
];

export function QuickAskBench() {
  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", color: "var(--text-primary)" }}>
      <QuickAsk
        minimized={false}
        draft=""
        providers={PROVIDERS}
        defaultProvider="opencode"
        defaultModels={{ opencode: "glm-5.3" }}
        defaultEfforts={{ opencode: "high" }}
        onMinimize={() => {}}
        onClose={() => {}}
        onInject={() => {}}
        onPromote={() => true}
        onPromoted={() => {}}
        saveImage={async (image) => ({ path: `/collees/${image.name}`, name: image.name })}
      />
    </div>
  );
}

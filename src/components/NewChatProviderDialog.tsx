// Avec quel agent ouvrir un chat : la première fenêtre de chaque chat, faite
// pour se passer de souris. L'agent habituel est déjà choisi, les flèches
// changent de rangée, Entrée ouvre. Un agent qui manque mène à son installation
// au lieu d'être une rangée morte.
import type { ChatAgent } from "../lib/providers";
import { moveRowFocus } from "../lib/rowFocus";
import { agentStateLabel } from "../lib/setupEnvironment";
import { t } from "../lib/i18n";
import { ProviderIcon } from "./icons";
import { RowButton } from "./ui";
import { LazyDialog } from "./ui/LazyDialog";
import "./NewChatProviderDialog.css";

export function NewChatProviderDialog({ agents, usual, onCreate, onSetUp, onClose }: {
  agents: ChatAgent[];
  /** agent par défaut des réglages : la rangée choisie à l'ouverture */
  usual?: string;
  onCreate: (provider: string) => void;
  onSetUp: () => void;
  onClose: () => void;
}) {
  const first = agents.find((agent) => agent.id === usual && agent.ok) ?? agents[0];
  return (
    <LazyDialog
      open
      size="s"
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={t("app.new-chat-with")}
      closeLabel={t("action.close")}
    >
      <div className="new-chat-agents" onKeyDown={moveRowFocus}>
        {agents.map((agent) => (
          <RowButton
            key={agent.id}
            className="new-chat-agent"
            autoFocus={agent === first}
            // la souris et les flèches tiennent la même rangée, comme dans un menu
            onPointerMove={(event) => { event.currentTarget.focus({ preventScroll: true }); }}
            onClick={() => { if (agent.ok) onCreate(agent.id); else onSetUp(); }}
          >
            <ProviderIcon provider={agent.id} size={16} />
            <span>{agent.label}</span>
            {!agent.ok && <small>{agentStateLabel("not_installed")}</small>}
          </RowButton>
        ))}
      </div>
    </LazyDialog>
  );
}

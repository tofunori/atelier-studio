// Menu d'un chat dans la colonne (bouton ⋯, clic droit).
import { message } from "@tauri-apps/plugin-dialog";
import { isDiscussionRoot } from "../../lib/discussions";
import { t } from "../../lib/i18n";
import type { ProjMeta } from "../../lib/projectMeta";
import { projectName } from "../../lib/projectsHome";
import { providerName } from "../../lib/providerName";
import { linkedConversations } from "../../lib/threadLinks";
import { wsSend } from "../../lib/wsBus";
import type { Thread } from "../../lib/ws";
import { ChevronIcon } from "../icons";
import { copyText } from "../ui";
import type { LazyDropdownMenuItem } from "../ui/LazyDropdownMenu";
import { CHAT_SEALS, ChatSeal, chatSealFor, type ChatSealId } from "./ChatSeal";
import { threadRoot } from "./sideColumnModel";
import { threadTitle } from "./threadTitle";

export type ThreadMenuContext = {
  threads: readonly Thread[];
  projects: readonly string[];
  projMeta: Record<string, ProjMeta>;
  favorites: readonly string[];
  chatSeals?: Record<string, string>;
  linkProviders: readonly { id: string; label: string }[];
  /** chats sélectionnés ensemble, s'ils comprennent celui-ci */
  selectedCount: number;
  /** le menu montre les projets où ranger le chat */
  moving: boolean;
  onMoving: (moving: boolean) => void;
  onRename: () => void;
  onToggleFavorite: (id: string) => void;
  onReorderFavorite: (from: string, to: string) => void;
  onSetSeal: (id: string, seal: ChatSealId) => void;
  onContinueWith: (thread: Thread, provider: string) => void;
  onUnlink: (childThreadId: string) => void;
  onDelete: () => void;
};

/** Le serveur refuse de déplacer un chat en cours : le dire sans l'aller-retour. */
function moveThread(thread: Thread, projectRoot: string) {
  if (thread.status === "running") message(t("thread.move-running"), { kind: "warning" }).catch(() => {});
  else wsSend({ type: "moveThread", threadId: thread.id, projectRoot });
}

function copyResumeCommand(thread: Thread) {
  if (!thread.sessionId) return;
  void copyText(thread.provider === "codex"
    ? `codex resume ${thread.sessionId}`
    : `cd ${JSON.stringify(thread.projectRoot || "~")} && claude --resume ${thread.sessionId}`);
}

export function threadMenuItems(thread: Thread, pinnedRow: boolean, c: ThreadMenuContext): LazyDropdownMenuItem[] {
  const elsewhere = c.projects.filter((root) => root !== threadRoot(thread));
  if (c.moving) {
    return [
      {
        key: "back",
        label: <><span className="ui-chevron-back"><ChevronIcon size={12} /></span><span>{t("thread.move")}</span></>,
        keepOpen: true,
        onSelect: () => c.onMoving(false),
      },
      ...elsewhere.map((root) => ({
        key: `move-${root}`,
        label: projectName(root, c.projMeta[root]),
        onSelect: () => moveThread(thread, root),
      })),
    ];
  }

  const linked = linkedConversations([...c.threads], thread.id);
  const unlink: LazyDropdownMenuItem[] = linked.map((relation) => ({
    key: `linked-unlink-${relation.childThreadId}`,
    label: linked.length === 1
      ? t("linkedConversation.unlinkFrom", { title: threadTitle(relation.thread) })
      : `${providerName(relation.thread.provider)} · ${threadTitle(relation.thread)}`,
    onSelect: () => c.onUnlink(relation.childThreadId),
  }));
  const others = c.linkProviders.filter((provider) => provider.id !== thread.provider);
  const seal = chatSealFor(thread.id, c.chatSeals);

  return [
    { key: "rename", label: t("action.rename"), onSelect: c.onRename },
    {
      key: "favorite",
      label: t(c.favorites.includes(thread.id) ? "action.unpin-tab" : "action.pin"),
      onSelect: () => c.onToggleFavorite(thread.id),
    },
    ...(pinnedRow ? [
      {
        key: "seal",
        label: t("rail.change-icon"),
        children: CHAT_SEALS.map(({ id }) => ({
          key: id,
          label: <span className="chat-seal-option"><ChatSeal seal={id} />{t(`seal.${id}`)}</span>,
          checked: seal === id,
          keepOpen: false,
          onSelect: () => c.onSetSeal(thread.id, id),
        })),
      },
      {
        key: "first",
        label: t("rail.first"),
        disabled: c.favorites[0] === thread.id,
        onSelect: () => c.onReorderFavorite(thread.id, c.favorites[0]),
      },
    ] : []),
    { key: "copy-resume", label: t("action.copy-resume"), disabled: !thread.sessionId, onSelect: () => copyResumeCommand(thread) },
    ...(others.length ? [{
      key: "linked-continue",
      label: t("linkedConversation.continueWith"),
      disabled: thread.status === "running" || !thread.projectRoot,
      children: others.map((provider) => ({
        key: `linked-continue-${provider.id}`,
        label: provider.label,
        onSelect: () => c.onContinueWith(thread, provider.id),
      })),
    }] : []),
    ...(unlink.length > 1
      ? [{ key: "linked-unlink", label: t("linkedConversation.unlinkFromMany"), children: unlink }]
      : unlink),
    ...(!isDiscussionRoot(thread.projectRoot) && elsewhere.length
      ? [{ key: "move", label: t("thread.move"), keepOpen: true, onSelect: () => c.onMoving(true) }]
      : []),
    {
      key: "delete",
      label: c.selectedCount > 1 ? t("sidebar.delete-many", { count: c.selectedCount }) : t("action.delete"),
      destructive: true,
      separatorBefore: true,
      onSelect: c.onDelete,
    },
  ];
}

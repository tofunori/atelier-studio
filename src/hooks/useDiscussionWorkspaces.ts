import { invoke } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { showError } from "../components/ui/toast";
import { discussionWorkspaceId, isFreeDiscussionThread, isLegacyDiscussionThread } from "../lib/discussions";
import { DISCUSSION_WORKSPACE_IDS_KEY, isUuid, loadDiscussionWorkspaceIds } from "../lib/projectStorage";
import type { Thread } from "../lib/ws";

type Identity = Pick<Thread, "projectRoot" | "discussionWorkspaceId" | "discussionDocument">;
type Host = {
  findThread(id: string): Thread | undefined;
  isSelected(id: string): boolean;
  isRunning(thread: Thread): boolean;
  socket(): Pick<WebSocket, "send" | "readyState"> | null;
  patch(id: string, changes: Partial<Identity>): void;
  onWorkspace(root: string, provider: string): void;
  onDocument(root: string, file: string): void;
};

async function workspace(id: string): Promise<string> {
  const root = await invoke<string>("discussion_workspace", { threadId: id });
  if (discussionWorkspaceId(root) !== id) throw new Error("Dossier de discussion invalide");
  return root;
}

// Même message au premier envoi et à la reprise. Le titre et la session
// native sont lus sur le fil actuel, pas sur la copie du jour de la coupure.
function publish(host: Host, thread: Thread): boolean {
  const socket = host.socket();
  if (socket?.readyState !== 1) return false;
  const { id, title, provider, projectRoot, sessionId, discussionDocument, discussionWorkspaceId } = thread;
  try {
    socket.send(JSON.stringify({
      type: "upsertThread",
      thread: {
        id, title, provider, projectRoot,
        sessionId: sessionId || undefined, discussionDocument, discussionWorkspaceId,
      },
    }));
    return true;
  } catch { return false; }
}

/** Une demande native par migration ou document, même si une sélection et
 * un envoi se croisent. Une réponse native ne vaut jamais autorisation de
 * ressusciter un fil supprimé ou de déplacer un fournisseur en activité. */
function createWorkspaces(current: () => Host | null) {
  let creating = false;
  let legacyIds: Record<string, string> | undefined;
  const migrations = new Map<string, Promise<string | null>>();
  const documents = new Map<string, string>();
  const unpublished = new Map<string, Identity>();

  function idFor(thread: Thread): string {
    if (isUuid(thread.discussionWorkspaceId)) return thread.discussionWorkspaceId;
    if (isUuid(thread.id)) return thread.id;
    // Les anciens identifiants non UUID sont rares. Lire le registre une
    // seule fois, et uniquement lorsqu'on rencontre l'un de ces fils.
    legacyIds ??= loadDiscussionWorkspaceIds();
    const known = legacyIds[thread.id];
    if (isUuid(known)) return known;
    const id = crypto.randomUUID();
    legacyIds[thread.id] = id;
    try { localStorage.setItem(DISCUSSION_WORKSPACE_IDS_KEY, JSON.stringify(legacyIds)); } catch {}
    return id;
  }

  function commit(host: Host, thread: Thread, changes: Partial<Identity>) {
    host.patch(thread.id, changes);
    const next = { ...thread, ...changes };
    if (publish(host, next)) unpublished.delete(next.id);
    else unpublished.set(next.id, {
      projectRoot: next.projectRoot,
      discussionWorkspaceId: next.discussionWorkspaceId,
      discussionDocument: next.discussionDocument,
    });
  }

  async function createDiscussion(id: string): Promise<string | null> {
    if (creating) return null;
    creating = true;
    try {
      const root = await workspace(id);
      return current() ? root : null;
    } catch (error) {
      if (current()) void showError(String(error));
      return null;
    } finally { creating = false; }
  }

  function migrateLegacyDiscussion(thread: Thread): Promise<string | null> {
    if (!isLegacyDiscussionThread(thread)) return Promise.resolve(thread.projectRoot || null);
    const host = current();
    if (!host || host.isRunning(thread)) return Promise.resolve(null);
    const pending = migrations.get(thread.id);
    if (pending) return pending;
    const id = idFor(thread);
    const promise = workspace(id).then((root) => {
      const live = current();
      const found = live?.findThread(thread.id);
      if (!live || !found || !isLegacyDiscussionThread(found) || live.isRunning(found)) return null;
      if (isUuid(found.discussionWorkspaceId) && found.discussionWorkspaceId !== id) return null;
      commit(live, found, { projectRoot: root, discussionWorkspaceId: id });
      if (live.isSelected(found.id)) live.onWorkspace(root, found.provider);
      return root;
    }).catch((error) => {
      if (current()) void showError(String(error));
      return null;
    }).finally(() => migrations.delete(thread.id));
    migrations.set(thread.id, promise);
    return promise;
  }

  function ensureDocument(thread: Thread) {
    const { id, projectRoot: root } = thread;
    const workspaceId = discussionWorkspaceId(root);
    if (!workspaceId || !isFreeDiscussionThread(thread) || documents.get(id) === root) return;
    documents.set(id, root);
    void invoke<string>("discussion_ensure_document", { threadId: workspaceId, format: "md" }).then((file) => {
      if (documents.get(id) !== root) return;
      if (typeof file !== "string" || !/^[^/\\]+\.md$/i.test(file)) throw new Error("Document de discussion invalide");
      const host = current();
      const found = host?.findThread(id);
      if (!host || !found || found.projectRoot !== root || !isFreeDiscussionThread(found) || !host.isSelected(id)) {
        // Ne pas remplacer l'ouverture en attente dans la nouvelle discussion.
        // En revenant dans celle-ci, l'effet redemandera son document.
        documents.delete(id);
        return;
      }
      if (found.discussionDocument !== file) commit(host, found, { discussionDocument: file });
      host.onDocument(root, file);
    }).catch((error) => {
      if (documents.get(id) !== root) return;
      documents.delete(id);
      if (current()) void showError(String(error));
    });
  }

  function reconcile(live: ReadonlyMap<string, Thread>, connected: boolean) {
    if (!documents.size && !unpublished.size) return;
    for (const [id, root] of documents) {
      if (live.get(id)?.projectRoot !== root) documents.delete(id);
    }
    const host = current();
    if (!host) return;
    for (const [id, patch] of unpublished) {
      const thread = live.get(id);
      if (!thread || thread.projectRoot !== patch.projectRoot
        || thread.discussionWorkspaceId !== patch.discussionWorkspaceId
        || thread.discussionDocument !== patch.discussionDocument) {
        unpublished.delete(id);
      } else if (connected) {
        if (!publish(host, thread)) break;
        unpublished.delete(id);
      }
    }
  }

  return { createDiscussion, migrateLegacyDiscussion, ensureDocument, reconcile };
}

export function useDiscussionWorkspaces({
  activeId, activeProject, threadsById, activeBusy, galleryUrl, connected, ...host
}: Host & {
  activeId: string | null;
  activeProject: string | null;
  threadsById: ReadonlyMap<string, Thread>;
  activeBusy: boolean;
  galleryUrl: string | null;
  connected: boolean;
}) {
  const latest = useRef<Host | null>(null);
  useLayoutEffect(() => {
    latest.current = host;
    return () => { latest.current = null; };
  });
  const [workspaces] = useState(() => createWorkspaces(() => latest.current));

  useEffect(() => {
    if (!activeId || activeBusy) return;
    const thread = threadsById.get(activeId);
    if (thread && isLegacyDiscussionThread(thread)) void workspaces.migrateLegacyDiscussion(thread);
  }, [activeId, threadsById, activeBusy, workspaces]);

  useEffect(() => {
    if (!activeId || !discussionWorkspaceId(activeProject)) return;
    const thread = threadsById.get(activeId);
    if (thread && thread.projectRoot === activeProject) workspaces.ensureDocument(thread);
  }, [activeId, activeProject, threadsById, galleryUrl, workspaces]);

  useEffect(() => {
    workspaces.reconcile(threadsById, connected);
  }, [threadsById, connected, workspaces]);

  return { createDiscussion: workspaces.createDiscussion, migrateLegacyDiscussion: workspaces.migrateLegacyDiscussion };
}

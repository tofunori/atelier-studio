// Garde des documents non enregistrés (audit du 2026-10-18, problème 1) :
// - question avant de fermer un onglet modifié ou de quitter ;
// - côté Tauri, publie le nombre de documents modifiés pour que la fermeture
//   de la fenêtre soit retenue (CloseRequested / ExitRequested,
//   src-tauri/src/lib.rs), et répond à `atelier-quit-requested`.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { showError } from "./ui/toast";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { t } from "../lib/i18n";
import {
  answerDiscard,
  beginDocumentExit,
  confirmDiscard,
  documentExitInProgress,
  nativeExitGuardCount,
  subscribeDiscardRequests,
  subscribeUnsavedDocuments,
  unconfirmedDocuments,
  unsavedDocuments,
  type DiscardRequest,
} from "../lib/unsavedDocuments";

export const QUIT_REQUESTED_EVENT = "atelier-quit-requested";

// Même détection que la dictée : la coquille Tauri pose ses internes sur
// window ; dans un navigateur (tests, dev web) rien n'est retenu côté natif.
const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export function UnsavedDocumentsGuard() {
  const [request, setRequest] = useState<DiscardRequest | null>(null);

  useEffect(() => subscribeDiscardRequests(setRequest), []);

  useEffect(() => {
    if (!inTauri()) return;
    let last = -1;
    const publish = () => {
      const count = nativeExitGuardCount();
      if (count === last) return;
      last = count;
      void invoke("set_unsaved_documents", { count }).catch(() => { /* coquille ancienne : rien à retenir */ });
    };
    publish();
    const unsubscribe = subscribeUnsavedDocuments(publish);
    let unlisten: UnlistenFn | null = null;
    let alive = true;
    let asking = false;
    const handleQuit = async () => {
      // accusé de réception : sans lui, la coquille laisse passer la demande
      // suivante (interface qui n'écoute plus, voir QuitGuard)
      void invoke("ack_quit_request").catch(() => {});
      if (!alive || asking || documentExitInProgress()) return;
      asking = true;
      let release: (() => void) | null = null;
      try {
        if (!await confirmDiscard("quit", unsavedDocuments()) || !alive) return;
        release = beginDocumentExit();
        if (!release) return;
        // Les brouillons partent sur le serveur AVANT la sortie : le
        // `pagehide` d'une WebView qu'on ferme n'est pas garanti.
        const unconfirmed = await unconfirmedDocuments();
        if (!alive) return;
        if (unconfirmed.length) {
          // Un serveur arrêté ou un éditeur muet ne confirmera jamais : dire
          // ce qui peut se perdre, puis laisser le choix de quitter.
          release();
          release = null;
          if (!await confirmDiscard("force-quit", unconfirmed.map(({ document }) => document)) || !alive) return;
          release = beginDocumentExit();
          if (!release) return;
        }
        await invoke("confirm_quit");
      } catch (error) {
        if (alive) void showError(String(error));
      } finally {
        release?.();
        asking = false;
      }
    };
    void listen(QUIT_REQUESTED_EVENT, () => { void handleQuit(); }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    }).catch(() => {});
    return () => {
      alive = false;
      unsubscribe();
      unlisten?.();
      // Plus personne ne répondra à `atelier-quit-requested` (App remplacé
      // par la notice de BootBoundary, par exemple) : la coquille ne doit
      // plus retenir la fermeture. Les éditeurs démontés avec l'app ont
      // laissé leurs brouillons de secours sur le serveur.
      void invoke("set_unsaved_documents", { count: 0 }).catch(() => {});
    };
  }, []);

  if (!request) return null;
  const refuse = () => answerDiscard(false);
  const names = request.documents.map((document) => document.title).join(", ");
  if (request.kind === "force-quit") {
    return (
      <ConfirmDialog destructive title={t("unsaved.force-quit-title")} description={t("unsaved.force-quit-help", { names })}
        confirmLabel={t("unsaved.force-quit-confirm")} onConfirm={() => answerDiscard(true)} onCancel={refuse} />
    );
  }
  if (request.kind === "quit") {
    return (
      <ConfirmDialog title={t("unsaved.quit-title")} description={t("unsaved.quit-help", { names })}
        confirmLabel={t("unsaved.quit-confirm")} onConfirm={() => answerDiscard(true)} onCancel={refuse} />
    );
  }
  const name = request.documents[0].title;
  const { onSave } = request;
  if (onSave) {
    return (
      <ConfirmDialog title={t("unsaved.save-title", { name })} description={t("unsaved.save-help")}
        other={{ label: t("unsaved.dont-save"), onSelect: () => answerDiscard(true) }}
        confirmLabel={t("action.save")} onConfirm={() => { refuse(); onSave(); }} onCancel={refuse} />
    );
  }
  return (
    <ConfirmDialog destructive title={t("unsaved.close-title", { name })} description={t("unsaved.close-help")}
      confirmLabel={t("unsaved.close-confirm")} onConfirm={() => answerDiscard(true)} onCancel={refuse} />
  );
}

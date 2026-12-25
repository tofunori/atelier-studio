// Image collée dans un message : sa pastille paraît aussitôt, dans le brouillon où
// on l'a collée, et y reçoit son fichier quand le serveur l'a écrite.
import { useEffect, useState } from "react";
import type { DraftAttachment, useChatDraftStore } from "../lib/chatDraftStore";
import { savedImageAttachment, type AttachedFigure } from "../lib/composerAttachments";
import { t } from "../lib/i18n";
import { createImageSaves } from "../lib/imageSaves";

export function usePastedImages({ ws, ready, updateDraft, adoptPreview, onRefused }: {
  ws: { readonly current: WebSocket | null };
  ready: boolean;
  updateDraft: ReturnType<typeof useChatDraftStore>["updateDraft"];
  /** Confie l'aperçu à qui le libérera quand plus rien ne le montre. */
  adoptPreview: (url: string) => void;
  onRefused: (reason: string) => void;
}) {
  const [saves] = useState(() => createImageSaves((request) => {
    if (ws.current?.readyState !== 1) return false;
    ws.current.send(JSON.stringify(request));
    return true;
  }));
  useEffect(() => { if (ready) saves.resume(); }, [ready, saves]);

  function attach(draftKey: string, image: Blob | string, figure?: AttachedFigure) {
    const imageUrl = typeof image === "string" ? image : URL.createObjectURL(image);
    if (typeof image !== "string") adoptPreview(imageUrl);
    const pending: DraftAttachment = {
      name: figure?.name || t("context.pasted-image"), lines: null, text: "", imageUrl, saving: true,
      ...(figure?.word ? { word: figure.text, notes: figure.notes } : {}),
    };
    const replace = (saved?: DraftAttachment) => updateDraft(draftKey, (draft) => ({
      ...draft,
      attachments: draft.attachments.flatMap((entry) => entry !== pending ? [entry] : saved ? [saved] : []),
    }));
    // La même figure du Word, jointe de nouveau, prend la place de la première :
    // son image a pu changer, ou elle a maintenant une note.
    const before = (entry: DraftAttachment) => !!pending.word && !!entry.word && (entry.word === pending.word || pending.word.startsWith(`${entry.word}\n`));
    updateDraft(draftKey, (draft) => ({
      ...draft, attachments: [...draft.attachments.filter((entry) => !before(entry)), pending],
    }));
    saves.save(image).then(({ path }) => replace(savedImageAttachment(imageUrl, path, figure)), (reason: unknown) => {
      replace();
      onRefused(reason instanceof Error ? reason.message : String(reason));
    });
  }

  return { attach, save: saves.save, answer: saves.answer };
}

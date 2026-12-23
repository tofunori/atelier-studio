// Image collée dans un message : sa pastille paraît aussitôt, dans le brouillon où
// on l'a collée, et y reçoit son fichier quand le serveur l'a écrite.
import { useEffect, useState } from "react";
import type { DraftAttachment, useChatDraftStore } from "../lib/chatDraftStore";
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

  /** `figure` : figure annotée d'un cahier, avec son nom et ses notes. */
  function attach(draftKey: string, image: Blob | string, figure?: { name: string; text: string }) {
    const imageUrl = typeof image === "string" ? image : URL.createObjectURL(image);
    if (typeof image !== "string") adoptPreview(imageUrl);
    const pending: DraftAttachment = {
      name: figure?.name || t("context.pasted-image"), lines: null, text: "", imageUrl, saving: true,
    };
    const replace = (saved?: DraftAttachment) => updateDraft(draftKey, (draft) => ({
      ...draft,
      attachments: draft.attachments.flatMap((entry) => entry !== pending ? [entry] : saved ? [saved] : []),
    }));
    updateDraft(draftKey, (draft) => ({ ...draft, attachments: [...draft.attachments, pending] }));
    saves.save(image).then(({ path, name }) => replace({
      name: figure?.name || name,
      lines: null,
      text: `${figure ? `${figure.text}\nFigure annotée` : "Image collée par l'utilisateur"} : ${path}\nLis ce fichier image (outil Read) avant de répondre.`,
      imageUrl,
      path,
    }), (reason: unknown) => {
      replace();
      onRefused(reason instanceof Error ? reason.message : String(reason));
    });
  }

  return { attach, save: saves.save, answer: saves.answer };
}

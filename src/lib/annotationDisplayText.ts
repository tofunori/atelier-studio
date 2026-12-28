import type { DraftAttachment } from './chatDraftStore';
import { shownRequest } from './agentRequest';
import { passageEnvelope } from './draftTiles';

/** Ce que le message envoyé garde à lire : les mots tapés, puis chaque passage
 *  joint et sa note, d'où qu'ils viennent (Word, PDF, LaTeX, Markdown, code,
 *  cahier). L'agent, lui, reçoit déjà le texte de toutes les pièces. */
export function annotationDisplayText(prompt: string, attachments: readonly DraftAttachment[]): string {
  const passages = attachments.map(attachment => {
    // Un collage et une demande de révision ont leur propre carte.
    if (attachment.kind === 'paste' || attachment.kind === 'review') return '';
    return shownRequest(attachment.text) ?? passageEnvelope(attachment) ?? (attachment.pdfAnnotation ? attachment.text : '');
  }).filter(text => text.trim());
  return passages.length ? [prompt, ...passages].filter(text => text.trim()).join('\n\n') : prompt;
}

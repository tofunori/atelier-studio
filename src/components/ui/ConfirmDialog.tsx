// Une question avant un geste. Le titre la pose, la phrase dit ce qui va
// arriver, le bouton porte le verbe du geste. Le clavier part de ce bouton,
// Entrée vaut donc « oui », sauf si le geste efface : il part d'« Annuler ».
// À monter seulement le temps de la question.
import { useRef, type ReactNode } from "react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../shadcn/alert-dialog"
import { t } from "../../lib/i18n"

export function ConfirmDialog(props: {
  title: ReactNode
  description?: ReactNode
  /** ce qu'il faut voir ou choisir avant de répondre */
  children?: ReactNode
  confirmLabel: ReactNode
  /** la page de la galerie, toujours en français, donne le sien */
  cancelLabel?: ReactNode
  /** le geste efface ou écrase quelque chose */
  destructive?: boolean
  /** une autre réponse, à gauche du pied */
  other?: { label: ReactNode; onSelect: () => void }
  onConfirm: () => void
  onCancel: () => void
}) {
  const confirm = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) props.onCancel() }}>
      <AlertDialogContent initialFocus={props.destructive ? cancel : confirm}>
        <AlertDialogHeader>
          <AlertDialogTitle>{props.title}</AlertDialogTitle>
          {props.description != null && <AlertDialogDescription>{props.description}</AlertDialogDescription>}
        </AlertDialogHeader>
        {props.children}
        <AlertDialogFooter start={props.other && (
          <AlertDialogAction variant="ghost" onClick={props.other.onSelect}>{props.other.label}</AlertDialogAction>
        )}>
          <AlertDialogCancel ref={cancel}>{props.cancelLabel ?? t("action.cancel")}</AlertDialogCancel>
          <AlertDialogAction ref={confirm} variant={props.destructive ? "destructive" : "default"} onClick={props.onConfirm}>
            {props.confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

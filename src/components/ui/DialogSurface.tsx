// Une fenêtre, partout la même : un titre, au besoin de quoi filtrer, un corps
// qui défile seul, puis ce qui a échoué et le pied.
// `onSubmit` en fait un formulaire : Entrée vaut alors l'action du pied.
import type { ReactNode } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../shadcn/dialog"
import { cn } from "../../lib/utils"
import { InlineNotice } from "./InlineNotice"
import "./DialogSurface.css"

export type DialogSurfaceProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  closeLabel?: string
  /** s : une question, m : un formulaire, l : une liste */
  size?: "s" | "m" | "l"
  className?: string
  /** ce qui filtre ou choisit la liste : reste en place quand elle défile */
  toolbar?: ReactNode
  children?: ReactNode
  /** pourquoi l'action n'a pas abouti : reste en vue, au-dessus du pied */
  error?: ReactNode
  /** à droite du pied : renoncer, puis une seule action pleine */
  footer?: ReactNode
  /** à gauche du pied : ce qui n'engage à rien */
  footerStart?: ReactNode
  onSubmit?: () => void
}

export function DialogSurface(props: DialogSurfaceProps) {
  const content = (
    <>
      {props.children != null && <div className="ui-window-body">{props.children}</div>}
      {props.error && <InlineNotice tone="error" className="ui-window-error">{props.error}</InlineNotice>}
      {(props.footer || props.footerStart) && (
        <DialogFooter start={props.footerStart}>{props.footer}</DialogFooter>
      )}
    </>
  )
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className={cn("ui-window", props.className)} data-size={props.size ?? "m"} closeLabel={props.closeLabel}>
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          {props.description != null && (
            <DialogDescription>{props.description}</DialogDescription>
          )}
        </DialogHeader>
        {props.toolbar && <div className="ui-window-bar">{props.toolbar}</div>}
        {props.onSubmit ? (
          <form
            className="ui-window-form"
            onSubmit={(event) => {
              event.preventDefault()
              // un sous-formulaire porté ailleurs (menu, liste) n'est pas le nôtre
              event.stopPropagation()
              props.onSubmit?.()
            }}
          >
            {content}
          </form>
        ) : content}
      </DialogContent>
    </Dialog>
  )
}

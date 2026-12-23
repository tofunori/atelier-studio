import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"

import { cn } from "@/lib/utils"
import { t } from "@/lib/i18n"
import { Button } from "@/components/shadcn/button"
import { CloseIcon } from "@/components/ui/CloseButton"

function Dialog({ ...props }: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogViewport({
  className,
  ...props
}: DialogPrimitive.Viewport.Props) {
  return (
    <DialogPrimitive.Viewport
      data-slot="dialog-viewport"
      className={cn(
        "tw:fixed tw:inset-0 tw:z-[var(--z-modal)] tw:flex tw:items-center tw:justify-center tw:overflow-hidden tw:p-6",
        className
      )}
      {...props}
    />
  )
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        "tw:fixed tw:inset-0 tw:isolate tw:z-[var(--z-modal)] tw:bg-[var(--scrim)] tw:duration-[var(--motion-fast)]",
        className
      )}
      {...props}
    />
  )
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  closeLabel = t("action.close"),
  overlayClassName,
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean
  closeLabel?: React.ReactNode
  overlayClassName?: string
}) {
    return (
    <DialogPortal>
      <DialogOverlay className={overlayClassName} />
      <DialogViewport>
        <DialogPrimitive.Popup
          data-slot="dialog-content"
          className={cn(
            "tw:relative tw:grid tw:max-h-full tw:min-h-0 tw:w-full tw:max-w-[calc(100%-2rem)] tw:gap-4 tw:rounded-[var(--radius-surface)] tw:bg-popover tw:p-5 tw:text-[length:var(--fs-body-s)] tw:text-popover-foreground tw:shadow-[var(--elevation-overlay)] tw:duration-[var(--motion-fast)] tw:outline-none tw:sm:max-w-sm",
            className
          )}
          {...props}
        >
          {children}
          {showCloseButton && (
            <DialogPrimitive.Close
              data-slot="dialog-close"
              render={
                <Button
                  variant="ghost"
                  className="ui-iconbtn ui-iconbtn--s ui-close tw:absolute tw:top-3 tw:right-3"
                  size="icon-xs"
                />
              }
            >
              <CloseIcon />
              <span className="tw:sr-only">{closeLabel}</span>
            </DialogPrimitive.Close>
          )}
        </DialogPrimitive.Popup>
      </DialogViewport>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      // à droite, la place de la croix
      className={cn("tw:flex tw:flex-col tw:gap-1 tw:pr-6", className)}
      {...props}
    />
  )
}

/** Le pied d'une fenêtre. À droite, renoncer puis agir : une seule action
 *  pleine. À gauche, `start` : ce qui n'engage à rien. */
function DialogFooter({
  className,
  start,
  children,
  ...props
}: React.ComponentProps<"div"> & { start?: React.ReactNode }) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("tw:flex tw:flex-wrap tw:items-center tw:justify-end tw:gap-2", className)}
      {...props}
    >
      {/* le mot d'un bouton fantôme tombe sur le bord du texte, pas son retrait */}
      {start && <div className="tw:mr-auto tw:flex tw:min-w-0 tw:items-center tw:[&>button:first-child]:-ml-3">{start}</div>}
      {children}
    </div>
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "tw:text-[length:var(--fs-title)] tw:font-semibold tw:leading-[1.3] tw:tracking-[-0.01em]",
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "tw:text-[length:var(--fs-body-s)] tw:leading-[1.5] tw:text-pretty tw:text-muted-foreground tw:*:[a]:underline tw:*:[a]:underline-offset-3 tw:*:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
  DialogViewport,
}

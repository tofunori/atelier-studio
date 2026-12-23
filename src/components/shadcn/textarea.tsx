import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const textareaVariants = cva(
  "tw:flex tw:min-h-20 tw:w-full tw:min-w-0 tw:resize-y tw:rounded-[var(--radius-control)] tw:border tw:px-2.5 tw:py-2 tw:text-[length:var(--fs-body-s)] tw:text-foreground tw:outline-none tw:placeholder:text-muted-foreground tw:disabled:pointer-events-none tw:disabled:cursor-default tw:disabled:opacity-[var(--disabled-opacity)] tw:aria-invalid:border-destructive tw:aria-invalid:ring-2 tw:aria-invalid:ring-destructive/20",
  {
    variants: {
      variant: {
        default:
          "tw:border-transparent tw:bg-fill-secondary tw:focus-visible:outline-solid tw:focus-visible:outline-[length:var(--focus-ring-width)] tw:focus-visible:outline-[var(--focus-ring-color)] tw:focus-visible:outline-offset-[var(--focus-ring-offset)]",
        bare:
          "tw:rounded-none tw:border-transparent tw:bg-transparent tw:p-0 tw:focus-visible:border-transparent tw:focus-visible:ring-0",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Textarea({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"textarea"> & VariantProps<typeof textareaVariants>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(textareaVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Textarea, textareaVariants }

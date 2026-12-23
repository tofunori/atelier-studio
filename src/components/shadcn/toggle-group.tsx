import * as React from "react"
import { Toggle as TogglePrimitive } from "@base-ui/react/toggle"
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const toggleGroupItemVariants = cva(
  "tw:inline-flex tw:items-center tw:justify-center tw:gap-1.5 tw:rounded-[var(--radius-surface)] tw:text-[length:var(--fs-body-s)] tw:text-muted-foreground tw:hover:bg-accent tw:hover:text-accent-foreground tw:focus-visible:outline-solid tw:focus-visible:outline-[length:var(--focus-ring-width)] tw:focus-visible:outline-[var(--focus-ring-color)] tw:focus-visible:outline-offset-[var(--focus-ring-offset)] tw:data-pressed:bg-accent tw:data-pressed:text-accent-foreground tw:disabled:opacity-[var(--disabled-opacity)] tw:[&_svg]:pointer-events-none tw:[&_svg]:shrink-0 tw:[&_svg:not([class*=size-])]:size-3.5",
  {
    variants: {
      variant: {
        default: "tw:bg-transparent",
        outline: "tw:border tw:border-input tw:bg-background",
      },
      size: {
        default: "tw:h-[var(--control-height)] tw:px-2.5",
        xs: "tw:h-[var(--control-height-s)] tw:gap-1 tw:px-2 tw:text-[length:var(--fs-caption)] tw:[&_svg:not([class*=size-])]:size-3",
        sm: "tw:h-[var(--control-height-s)] tw:px-2 tw:text-[length:var(--fs-caption)]",
        lg: "tw:h-[var(--control-height-l)] tw:px-3",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
)

function ToggleGroup<Value extends string>({
  className,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive<Value>>) {
  return (
    <ToggleGroupPrimitive
      data-slot="toggle-group"
      className={cn("tw:flex tw:w-fit tw:flex-row tw:items-center tw:gap-1", className)}
      {...props}
    />
  )
}

function ToggleGroupItem<Value extends string>({
  className,
  variant = "default",
  size = "default",
  ...props
}: React.ComponentProps<typeof TogglePrimitive<Value>> &
  VariantProps<typeof toggleGroupItemVariants>) {
  return (
    <TogglePrimitive
      type="button"
      data-slot="toggle-group-item"
      className={cn(toggleGroupItemVariants({ variant, size }), className)}
      {...props}
    />
  )
}

export { ToggleGroup, ToggleGroupItem }

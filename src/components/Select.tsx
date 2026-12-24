import { useRef, type ComponentProps, type ReactNode } from "react";
import {
  Select as ShadcnSelect,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "./shadcn/select";
import { cn } from "../lib/utils";

export type SelectOption = {
  value: string;
  label: string;
  icon?: ReactNode;
  /** Ligne d'explication sous le libellé (menus du compositeur). */
  description?: ReactNode;
  disabled?: boolean;
};

export type SelectOptionGroup = {
  label?: ReactNode;
  options: SelectOption[];
};

export type SelectProps = {
  value: string;
  onChange: (value: string) => void;
  options?: SelectOption[];
  groups?: SelectOptionGroup[];
  compact?: boolean;
  disabled?: boolean;
  placeholder?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  title?: string;
  ariaLabel?: string;
  /** Bulle native au survol. À couper quand un libellé visible dit déjà la
   *  même chose : elle repasse alors par-dessus le panneau pour répéter le
   *  label (capture Thierry 2026-08-31). Le nom accessible, lui, reste. */
  tooltip?: boolean;
  className?: string;
  triggerIcon?: ReactNode;
  /** Dans une barre étroite, cette icône remplace le libellé (SurfaceBar.css). */
  foldIcon?: ReactNode;
  menuLabel?: ReactNode;
  menuClassName?: string;
  /** Sous les choix, hors de la liste. */
  footer?: ReactNode;
  portalContainer?: ComponentProps<typeof SelectContent>["portalContainer"] | null;
  positionerClassName?: string;
  alignItemWithTrigger?: ComponentProps<typeof SelectContent>["alignItemWithTrigger"];
  align?: ComponentProps<typeof SelectContent>["align"];
};

/**
 * Product adapter for Atelier's existing select API.
 * The callsites keep their domain-friendly `options` shape while the
 * interaction, focus management and popup positioning come from Base UI.
 */
export function Select(p: SelectProps) {
  const groups = p.groups ?? [];
  const options = groups.length ? groups.flatMap((group) => group.options) : (p.options ?? []);
  const selected = options.find((option) => option.value === p.value);
  const items = options.map(({ value, label }) => ({ value, label }));
  const portalContainer = useRef<HTMLElement>(null);
  // Dans une fenêtre, le corps défile seul et couperait la liste : elle
  // s'accroche au cadre de la fenêtre.
  const attach = (element: HTMLSpanElement | null) => {
    portalContainer.current = element?.closest(".ui-window")?.parentElement ?? element;
  };
  const renderOption = (option: SelectOption) => (
    <SelectItem
      key={option.value}
      value={option.value}
      label={option.label}
      disabled={option.disabled}
      className={`custom-select-option ${option.icon ? "has-icon" : ""}`}
    >
      {option.icon && <span className="custom-select-option-icon">{option.icon}</span>}
      <span className="custom-select-option-label">{option.label}</span>
      {option.description && <span className="custom-select-option-desc">{option.description}</span>}
    </SelectItem>
  );

  return (
    <span
      ref={attach}
      className={cn("custom-select", p.compact && "compact", p.triggerIcon && "icon-only", p.foldIcon && "folds", p.className)}
      data-value={p.value}
    >
      <ShadcnSelect
        value={p.value}
        items={items}
        disabled={p.disabled}
        open={p.open}
        defaultOpen={p.defaultOpen}
        onOpenChange={(open) => p.onOpenChange?.(open)}
        onValueChange={(value) => {
          if (typeof value === "string") p.onChange(value);
        }}
      >
      <SelectTrigger
        size={p.compact ? "sm" : "default"}
        title={p.tooltip === false ? undefined : p.title}
        aria-label={p.ariaLabel ?? p.title}
        className={cn("custom-select-trigger", p.compact && "compact", p.triggerIcon && "icon-only")}
      >
        {p.foldIcon && <span className="custom-select-fold" aria-hidden="true">{p.foldIcon}</span>}
        {p.triggerIcon ? (
          <span className="custom-select-trigger-icon" aria-hidden="true">{p.triggerIcon}</span>
        ) : (
          <SelectValue placeholder={p.placeholder}>
            {() => selected ? (
              <span className="custom-select-label tw:flex tw:min-w-0 tw:items-center tw:gap-1.5 tw:truncate">
                {selected.icon && <span className="custom-select-icon">{selected.icon}</span>}
                <span>{selected.label}</span>
              </span>
            ) : (
              <span className="custom-select-label tw:flex tw:min-w-0 tw:items-center tw:gap-1.5 tw:truncate">
                <span>{p.placeholder ?? p.value}</span>
              </span>
            )}
          </SelectValue>
        )}
      </SelectTrigger>
      <SelectContent
        className={cn("custom-select-menu", p.menuClassName)}
        portalContainer={p.portalContainer === null ? undefined : p.portalContainer ?? portalContainer}
        positionerClassName={p.positionerClassName}
        alignItemWithTrigger={p.alignItemWithTrigger ?? false}
        align={p.align ?? "start"}
        footer={p.footer}
      >
        {groups.length ? groups.map((group, index) => (
          <SelectGroup key={`group-${index}`}>
            {group.label != null && <SelectLabel className="custom-select-menu-label">{group.label}</SelectLabel>}
            {group.options.map(renderOption)}
          </SelectGroup>
        )) : (
          <SelectGroup>
            {p.menuLabel != null && <SelectLabel className="custom-select-menu-label">{p.menuLabel}</SelectLabel>}
            {options.map(renderOption)}
          </SelectGroup>
        )}
      </SelectContent>
      </ShadcnSelect>
    </span>
  );
}

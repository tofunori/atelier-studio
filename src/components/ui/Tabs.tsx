import type { ComponentProps } from "react";
import {
  Tabs as ShadcnTabs,
  TabsContent as ShadcnTabsContent,
  TabsList as ShadcnTabsList,
  TabsTrigger as ShadcnTabsTrigger,
} from "../shadcn/tabs";
import { cx } from "./internal";

type ClassNameValue<State> = string | ((state: State) => string | undefined) | undefined;

function mergeClassName<State>(base: string, className: ClassNameValue<State>): ClassNameValue<State> {
  return typeof className === "function"
    ? (state) => cx(base, className(state))
    : cx(base, className);
}

/** Controlled Tabs root for richer panels that need the full Base UI contract. */
export function Tabs({ className, ...props }: ComponentProps<typeof ShadcnTabs>) {
  return <ShadcnTabs {...props} className={mergeClassName("ui-tabs-root", className)} />;
}

export function TabsList({ className, ...props }: ComponentProps<typeof ShadcnTabsList>) {
  return <ShadcnTabsList {...props} className={mergeClassName("ui-tabs-list", className)} />;
}

export function TabsTrigger({ className, ...props }: ComponentProps<typeof ShadcnTabsTrigger>) {
  return <ShadcnTabsTrigger {...props} className={mergeClassName("ui-tabs-trigger", className)} />;
}

export function TabsContent({ className, ...props }: ComponentProps<typeof ShadcnTabsContent>) {
  return <ShadcnTabsContent {...props} className={mergeClassName("ui-tabs-content", className)} />;
}

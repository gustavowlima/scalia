import { Tabs as TabsPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

// Doop Tabs: a pill track as wide as its tabs; `pending` puts the orange dot on a tab with something to do.
export const Tabs = TabsPrimitive.Root;

export function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(
        "mb-1.5 inline-flex gap-0.5 self-start rounded-control bg-fill-faint p-[3px]",
        className,
      )}
      {...props}
    />
  );
}

export function TabsTrigger({
  className,
  pending = false,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger> & { pending?: boolean }) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      data-pending={pending || undefined}
      className={cn(
        "relative h-7 cursor-default whitespace-nowrap rounded-control px-3 text-small font-medium text-text-muted hover:bg-fill hover:text-text data-[state=active]:bg-fill-active data-[state=active]:text-text",
        "data-pending:pr-6 data-pending:after:absolute data-pending:after:top-1/2 data-pending:after:right-2.5 data-pending:after:size-[7px] data-pending:after:-translate-y-1/2 data-pending:after:rounded-full data-pending:after:bg-warning",
        className,
      )}
      {...props}
    />
  );
}

export const TabsContent = TabsPrimitive.Content;

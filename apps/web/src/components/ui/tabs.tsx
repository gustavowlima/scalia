import { Link } from "@tanstack/react-router";
import { Tabs as TabsPrimitive } from "radix-ui";
import type * as React from "react";
import type { LinkTarget } from "@/lib/routes";
import { cn } from "@/lib/utils";

// Doop Tabs: a pill track as wide as its tabs (28px tabs in a 3px track, 6px below it); `pending` puts the orange
// dot on a tab with something to do. The same look serves in-page tabs (Radix) and route tabs (NavTabs).
const track = "mb-1.5 inline-flex gap-0.5 self-start rounded-control bg-fill-faint p-[3px]";
const tab =
  "relative inline-flex h-7 cursor-default items-center whitespace-nowrap rounded-control px-3 text-small font-medium text-text-muted no-underline hover:bg-fill hover:text-text";

export const Tabs = TabsPrimitive.Root;

export function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return <TabsPrimitive.List data-slot="tabs-list" className={cn(track, className)} {...props} />;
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
        tab,
        "data-[state=active]:bg-fill-active data-[state=active]:text-text",
        "data-pending:pr-6 data-pending:after:absolute data-pending:after:top-1/2 data-pending:after:right-2.5 data-pending:after:size-[7px] data-pending:after:-translate-y-1/2 data-pending:after:rounded-full data-pending:after:bg-warning",
        className,
      )}
      {...props}
    />
  );
}

export const TabsContent = TabsPrimitive.Content;

// Tabs whose views are routes: each tab is a link, the current one is marked with aria-current.
export function NavTabs({
  label,
  items,
}: {
  label: string;
  items: ReadonlyArray<{ label: string; target: LinkTarget; current: boolean }>;
}) {
  return (
    <nav aria-label={label} className={track}>
      {items.map((item) => (
        <Link
          key={item.label}
          {...item.target}
          aria-current={item.current ? "page" : undefined}
          className={cn(tab, item.current && "bg-fill-active text-text")}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

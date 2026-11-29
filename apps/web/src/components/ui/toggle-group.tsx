import { ToggleGroup as ToggleGroupPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

// Doop Segmented: picks one mode of the same screen; the chosen segment is raised. For sections use Tabs.
export function Segmented({
  className,
  onValueChange,
  ...props
}: Omit<
  React.ComponentProps<typeof ToggleGroupPrimitive.Root>,
  "type" | "value" | "defaultValue" | "onValueChange"
> & {
  value: string;
  onValueChange?: (value: string) => void;
}) {
  return (
    <ToggleGroupPrimitive.Root
      data-slot="segmented"
      type="single"
      // A segmented control always has a choice: ignore the deselect radix sends on a second click.
      onValueChange={(v: string) => v && onValueChange?.(v)}
      className={cn("inline-flex gap-0.5 self-start rounded-control bg-fill p-[3px]", className)}
      {...props}
    />
  );
}

export function SegmentedItem({
  className,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item>) {
  return (
    <ToggleGroupPrimitive.Item
      data-slot="segmented-item"
      className={cn(
        "h-7 cursor-default whitespace-nowrap rounded-control px-3.5 text-small font-medium text-text-2 hover:text-text data-[state=on]:bg-raised data-[state=on]:text-text data-[state=on]:shadow-[0_1px_2px_var(--color-shadow)]",
        className,
      )}
      {...props}
    />
  );
}

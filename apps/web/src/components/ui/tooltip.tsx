import { Tooltip as TooltipPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

// Doop Tooltip: one short line naming what a control does. Never the only instruction.
export const TooltipProvider = TooltipPrimitive.Provider;
export const Tooltip = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export function TooltipContent({
  className,
  sideOffset = 6,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip"
        sideOffset={sideOffset}
        className={cn(
          "z-50 rounded-[10px] bg-raised px-2.5 py-1.5 text-small text-text shadow-[inset_0_0_0_1px_var(--color-border-strong)]",
          className,
        )}
        {...props}
      />
    </TooltipPrimitive.Portal>
  );
}

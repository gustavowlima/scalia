import { IconCheck } from "@tabler/icons-react";
import { Checkbox as CheckboxPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

// Doop Checkbox: checked fills with primary and a tick.
export function Checkbox({
  className,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "inline-flex size-[18px] shrink-0 items-center justify-center rounded-[5px] bg-fill-faint shadow-[inset_0_0_0_1px_var(--color-border-strong)] data-[state=checked]:bg-primary data-[state=checked]:text-on-primary data-[state=checked]:shadow-none disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator>
        <IconCheck size={14} stroke={3} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

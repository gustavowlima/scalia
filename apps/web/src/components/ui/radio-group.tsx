import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

// Doop OptionCard as a radio: a card with title and hint; chosen = primary edge + faint wash.
export function RadioGroup({
  className,
  ...props
}: React.ComponentProps<typeof RadioGroupPrimitive.Root>) {
  return (
    <RadioGroupPrimitive.Root
      data-slot="radio-group"
      className={cn("grid gap-2", className)}
      {...props}
    />
  );
}

export function OptionCard({
  className,
  title,
  hint,
  ...props
}: Omit<React.ComponentProps<typeof RadioGroupPrimitive.Item>, "title"> & {
  title: string;
  hint?: string;
}) {
  return (
    <RadioGroupPrimitive.Item
      data-slot="option-card"
      className={cn(
        "group flex w-full cursor-default items-center gap-3 rounded-[14px] bg-fill-faint px-4 py-3 text-left shadow-[inset_0_0_0_1px_var(--color-border)] hover:bg-fill data-[state=checked]:bg-primary-faint data-[state=checked]:shadow-[inset_0_0_0_1px_var(--color-primary)]",
        className,
      )}
      {...props}
    >
      <span className="flex size-[18px] shrink-0 items-center justify-center rounded-full bg-fill shadow-[inset_0_0_0_1px_var(--color-border-strong)] group-data-[state=checked]:bg-primary group-data-[state=checked]:shadow-none">
        <RadioGroupPrimitive.Indicator className="size-1.5 rounded-full bg-on-primary" />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-body font-medium text-text">{title}</span>
        {hint && <span className="text-small text-text-muted">{hint}</span>}
      </span>
    </RadioGroupPrimitive.Item>
  );
}

import type * as React from "react";
import { cn } from "@/lib/utils";

// Doop FormField box: pill, faint fill, 1px inner edge; focus = primary edge + soft ring; aria-invalid = danger edge.
export const fieldBox =
  "min-h-[38px] w-full rounded-control bg-fill-faint px-3.5 py-2 text-[13.5px] leading-5 text-text shadow-[inset_0_0_0_1px_var(--color-border)] outline-none transition-shadow duration-150 placeholder:text-text-dim focus-visible:shadow-[inset_0_0_0_1px_var(--color-primary),0_0_0_3px_var(--color-primary-soft)] focus-visible:outline-none aria-invalid:shadow-[inset_0_0_0_1px_var(--color-danger)] disabled:text-text-dim";

export function Input({ className, ...props }: React.ComponentProps<"input">) {
  return <input data-slot="input" className={cn(fieldBox, className)} {...props} />;
}

export function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(fieldBox, "min-h-[76px] rounded-field font-mono text-small", className)}
      {...props}
    />
  );
}

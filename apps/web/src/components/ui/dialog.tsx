import { Dialog as DialogPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

// Doop Dialog: confirms an action with a consequence, over the scrim. Cancel left, named action right.
export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export function DialogContent({
  className,
  title,
  description,
  actions,
  children,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  title: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-scrim" />
      {/* A form taller than the window scrolls inside the dialog, so its title and its button stay reachable. */}
      <DialogPrimitive.Content
        data-slot="dialog"
        className={cn(
          "fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-32px)] w-[380px] -translate-x-1/2 -translate-y-1/2 flex-col gap-2 overflow-y-auto rounded-panel bg-card p-6 shadow-float outline-none",
          className,
        )}
        {...props}
      >
        <DialogPrimitive.Title className="text-title font-semibold text-text">
          {title}
        </DialogPrimitive.Title>
        {description && (
          <DialogPrimitive.Description className="text-body text-text-muted">
            {description}
          </DialogPrimitive.Description>
        )}
        {children}
        {actions && <div className="mt-4 flex justify-between gap-2">{actions}</div>}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

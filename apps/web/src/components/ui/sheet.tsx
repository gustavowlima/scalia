import { IconDots, IconX } from "@tabler/icons-react";
import { Dialog as SheetPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

// Doop Drawer: enters from the right over the scrim to edit one thing without leaving the screen.
// Title, one line of context, optional tabs, scrolling body and a fixed footer (cancel left, action right).
export const Sheet = SheetPrimitive.Root;
export const SheetTrigger = SheetPrimitive.Trigger;
export const SheetClose = SheetPrimitive.Close;

export function SheetContent({
  className,
  size = "normal",
  title,
  sub,
  icon,
  tabs,
  footer,
  onMore,
  children,
  ...props
}: Omit<React.ComponentProps<typeof SheetPrimitive.Content>, "title"> & {
  size?: "normal" | "wide";
  title: string;
  sub?: string;
  icon?: React.ReactNode;
  tabs?: React.ReactNode;
  footer?: React.ReactNode;
  onMore?: () => void;
}) {
  return (
    <SheetPrimitive.Portal>
      <SheetPrimitive.Overlay className="fixed inset-0 z-40 bg-scrim" />
      <SheetPrimitive.Content
        data-slot="drawer"
        aria-describedby={undefined}
        className={cn(
          "fixed inset-y-0 right-0 z-50 flex flex-col border-l border-border-strong bg-card shadow-[-24px_0_48px_-12px_var(--color-shadow)] outline-none",
          size === "wide" ? "w-[820px]" : "w-[560px]",
          className,
        )}
        {...props}
      >
        <header className="flex items-center gap-3 px-6 pt-5 pb-3.5">
          {icon && (
            <span className="flex size-[38px] shrink-0 items-center justify-center rounded-[10px] bg-raised">
              {icon}
            </span>
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <SheetPrimitive.Title className="text-title font-semibold text-text">
              {title}
            </SheetPrimitive.Title>
            {sub && <span className="text-small text-text-muted">{sub}</span>}
          </div>
          {onMore && (
            <button
              type="button"
              aria-label="More actions"
              onClick={onMore}
              className="flex size-[30px] items-center justify-center rounded-full bg-fill-faint text-text-2"
            >
              <IconDots size={16} />
            </button>
          )}
          <SheetPrimitive.Close
            aria-label="Close"
            className="flex size-[30px] items-center justify-center rounded-full bg-fill-faint text-text-2"
          >
            <IconX size={16} />
          </SheetPrimitive.Close>
        </header>
        {tabs && <div className="border-b border-border px-6 pb-3.5">{tabs}</div>}
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
          {children}
        </div>
        {footer && (
          <footer className="flex items-center justify-between gap-2 border-t border-border px-6 py-3.5">
            {footer}
          </footer>
        )}
      </SheetPrimitive.Content>
    </SheetPrimitive.Portal>
  );
}

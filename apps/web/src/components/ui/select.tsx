import { IconCheck, IconChevronDown } from "@tabler/icons-react";
import { Select as SelectPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

// Doop Select: shows the current value and a chevron, sized to its text (min 132px), never wraps.
// Up to three options, prefer Segmented or OptionCard.
export const Select = SelectPrimitive.Root;
export const SelectValue = SelectPrimitive.Value;

export function SelectTrigger({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger>) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select"
      className={cn(
        "inline-flex h-[30px] min-w-[132px] cursor-default items-center justify-between gap-2 self-start whitespace-nowrap rounded-control bg-fill px-3.5 text-body text-text hover:bg-fill-hover",
        className,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon>
        <IconChevronDown size={14} className="text-text-muted" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

export function SelectContent({
  className,
  children,
  position = "popper",
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        position={position}
        sideOffset={6}
        className={cn(
          "z-50 min-w-(--radix-select-trigger-width) rounded-menu bg-raised p-1.5 shadow-[0_24px_48px_-12px_var(--color-shadow),inset_0_0_0_1px_var(--color-border-strong)]",
          className,
        )}
        {...props}
      >
        <SelectPrimitive.Viewport>{children}</SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

export function SelectItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      className={cn(
        "relative flex h-8 cursor-default items-center rounded-[9px] pr-8 pl-2.5 text-body text-text outline-none data-highlighted:bg-fill",
        className,
      )}
      {...props}
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator className="absolute right-2.5">
        <IconCheck size={14} />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}

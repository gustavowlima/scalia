import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

// Doop Button: pill, 30px (sm) or 26px (xs); one primary per screen. An icon-only button is a circle.
export const buttonVariants = cva(
  "relative inline-flex shrink-0 cursor-default items-center justify-center gap-2 whitespace-nowrap rounded-control font-medium transition-[background,color,transform] duration-150 active:scale-[0.97] disabled:pointer-events-none motion-reduce:transition-none motion-reduce:active:scale-100 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      tone: {
        primary:
          "bg-primary text-on-primary hover:bg-primary-hover disabled:bg-primary-soft disabled:text-text-dim",
        secondary:
          "bg-fill text-text hover:bg-fill-hover disabled:bg-fill-faint disabled:text-text-dim",
        ghost: "bg-transparent text-text-2 hover:bg-fill disabled:text-text-dim",
        link: "bg-transparent px-2 text-success hover:bg-success-soft disabled:text-text-dim",
        danger: "bg-transparent text-danger hover:bg-danger-soft disabled:text-text-dim",
      },
      size: {
        sm: "h-[30px] px-3 text-body leading-[21px]",
        xs: "h-[26px] px-2.5 text-small leading-[18px]",
        icon: "size-[30px] p-0",
        "icon-xs": "size-[26px] p-0",
      },
    },
    defaultVariants: { tone: "secondary", size: "sm" },
  },
);

export function Button({
  className,
  tone,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      data-slot="button"
      type={asChild ? undefined : (props.type ?? "button")}
      className={cn(buttonVariants({ tone, size }), className)}
      {...props}
    />
  );
}

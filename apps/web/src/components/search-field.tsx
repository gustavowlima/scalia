import { IconSearch } from "@tabler/icons-react";
import { useEffect, useRef } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

// Doop SearchField: icon, field and the "/" shortcut, which focuses it from anywhere on the page except another field.
// One per screen, since every one answers "/".
export function SearchField({
  label,
  value,
  onChange,
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null; // KeyboardEvent targets on a document are elements
      if (e.key !== "/" || target?.closest("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
      ref.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className={cn("relative w-[280px]", className)}>
      <IconSearch
        size={16}
        stroke={1.8}
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-text-muted"
      />
      <Input
        ref={ref}
        aria-label={label}
        aria-keyshortcuts="/"
        placeholder={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-[34px] min-h-0 py-1 pr-9 pl-9"
      />
      <kbd
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 rounded-[6px] bg-fill px-1.5 font-mono text-[11px] text-text-muted"
      >
        /
      </kbd>
    </div>
  );
}

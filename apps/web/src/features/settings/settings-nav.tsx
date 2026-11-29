import { Link } from "@tanstack/react-router";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";

export type SettingsKey = "storage" | "members" | "tokens" | "security";

// C-09: Storage, Members, API tokens and Security live inside Settings. The left column marks the current one.
const ITEMS: ReadonlyArray<{
  key: SettingsKey;
  label: string;
  target:
    | typeof routes.settingsStorage
    | typeof routes.settingsMembers
    | typeof routes.settingsTokens
    | typeof routes.security;
}> = [
  { key: "storage", label: "Storage", target: routes.settingsStorage },
  { key: "members", label: "Members", target: routes.settingsMembers },
  { key: "tokens", label: "Tokens", target: routes.settingsTokens },
  { key: "security", label: "Security", target: routes.security },
];

export function SettingsNav({ current }: { current: SettingsKey }) {
  return (
    <nav aria-label="Settings sections" className="flex w-[180px] shrink-0 flex-col gap-0.5">
      {ITEMS.map((item) => (
        <Link
          key={item.key}
          {...item.target}
          aria-current={current === item.key ? "page" : undefined}
          className={cn(
            "flex h-9 items-center rounded-row border border-transparent px-3 text-body text-text no-underline hover:bg-fill-faint",
            current === item.key && "border-border-strong bg-fill-faint",
          )}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

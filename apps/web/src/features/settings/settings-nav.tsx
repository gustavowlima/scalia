import {
  IconAdjustmentsHorizontal,
  IconDatabase,
  IconKey,
  IconUser,
  IconUsers,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import type * as React from "react";
import { AppShell } from "@/components";
import { type LinkTarget, routes } from "@/lib/routes";
import { cn } from "@/lib/utils";

export type SettingsKey = "general" | "members" | "tokens" | "storage" | "account";

// The Settings menu of the frame (Hr8iJ__xT7), in its order. Approvals, Registries and Integrations have no screen in
// phase 1, so they are left out until they ship.
const ITEMS: ReadonlyArray<{
  key: SettingsKey;
  label: string;
  target: LinkTarget;
  icon: React.ElementType;
}> = [
  { key: "general", label: "General", target: routes.settings, icon: IconAdjustmentsHorizontal },
  { key: "members", label: "Members", target: routes.settingsMembers, icon: IconUsers },
  { key: "tokens", label: "API tokens", target: routes.settingsTokens, icon: IconKey },
  {
    key: "storage",
    label: "Backup destination",
    target: routes.settingsStorage,
    icon: IconDatabase,
  },
  { key: "account", label: "Account and security", target: routes.security, icon: IconUser },
];

function SettingsNav({ current }: { current: SettingsKey }) {
  return (
    <nav aria-label="Settings sections" className="flex w-[200px] shrink-0 flex-col gap-0.5">
      {ITEMS.map(({ key, label, target, icon: Icon }) => (
        <Link
          key={key}
          {...target}
          aria-current={current === key ? "page" : undefined}
          className={cn(
            "flex h-9 items-center gap-2.5 whitespace-nowrap rounded-row border border-transparent px-3 text-body text-text no-underline hover:bg-fill-faint [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-text-2",
            current === key && "border-border-strong bg-fill-faint",
          )}
        >
          <Icon stroke={1.8} />
          {label}
        </Link>
      ))}
    </nav>
  );
}

// Every Settings page (General, Members, API tokens, Backup destination, Account and security): the wide panel with
// the Settings menu on the left and the page on its right.
export function SettingsShell({
  current,
  title,
  actions,
  children,
}: {
  current: SettingsKey;
  title: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <AppShell current="settings" crumbs="Settings" title={title} actions={actions} width="wide">
      <div className="flex items-start gap-7">
        <SettingsNav current={current} />
        <div className="flex min-w-0 flex-1 flex-col gap-2.5 pb-[22px]">{children}</div>
      </div>
    </AppShell>
  );
}

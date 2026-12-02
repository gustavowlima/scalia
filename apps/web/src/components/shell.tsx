import {
  IconActivity,
  IconChevronLeft,
  IconFileText,
  IconHome,
  IconLayoutGrid,
  IconServer2,
  IconSettings,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import type * as React from "react";
import { type LinkTarget, routes } from "@/lib/routes";
import { cn } from "@/lib/utils";

export type NavKey = "dashboard" | "projects" | "servers" | "monitors" | "activity" | "settings";

// FR-034. Monitors stays visible but marked "soon" until its phase ships. It has no route yet, so it links nowhere.
export const NAV: ReadonlyArray<{
  key: NavKey;
  label: string;
  target?: LinkTarget | undefined;
  icon: React.ElementType;
  soon?: true;
}> = [
  { key: "dashboard", label: "Dashboard", target: routes.home, icon: IconHome },
  { key: "projects", label: "Projects", target: routes.projects, icon: IconLayoutGrid },
  { key: "servers", label: "Servers", target: routes.servers, icon: IconServer2 },
  { key: "monitors", label: "Monitors", icon: IconActivity, soon: true },
  { key: "activity", label: "Activity", target: routes.activity, icon: IconFileText },
];

// The F1 mark: outer bars follow the text colour so it reads in both themes; the middle bar is primary.
export function Logo({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden className={className}>
      <rect x="10" y="4" width="17" height="6" rx="3" fill="currentColor" />
      <rect x="5" y="13" width="22" height="6" rx="3" fill="var(--color-primary)" />
      <rect x="5" y="22" width="17" height="6" rx="3" fill="currentColor" />
    </svg>
  );
}

function NavItem({
  target,
  current,
  children,
}: {
  target?: LinkTarget | undefined;
  current: boolean;
  children: React.ReactNode;
}) {
  const className = cn(
    "flex h-9 items-center gap-3 rounded-row border border-transparent px-3 text-body text-text no-underline hover:bg-fill-faint [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-text-2",
    current && "border-border-strong bg-fill-faint",
  );
  // A "soon" entry has no target: it stays in the list as an anchor that does not navigate.
  if (target === undefined) {
    return (
      // biome-ignore lint/a11y/useValidAnchor: no route exists yet, so the anchor has no real target and never navigates.
      <a
        href="#"
        aria-disabled="true"
        onClick={(event) => event.preventDefault()}
        className={className}
      >
        {children}
      </a>
    );
  }
  return (
    <Link
      {...target}
      aria-current={current ? "page" : undefined}
      // The shell's `current` marks the section; exact matching keeps "/" from looking active on every page.
      activeOptions={{ exact: true }}
      className={className}
    >
      {children}
    </Link>
  );
}

function Sidebar({ current, org }: { current: NavKey; org: string }) {
  return (
    <aside className="flex w-[268px] shrink-0 flex-col gap-0.5 px-3 pt-9 pb-3">
      <div className="flex items-center gap-2.5 px-3 pb-[22px] text-body font-semibold">
        <Logo />
        Scalia
      </div>
      <nav aria-label="Main" className="flex flex-col gap-0.5">
        {NAV.map(({ key, label, target, icon: Icon, soon }) => (
          <NavItem key={key} target={target} current={current === key}>
            <Icon stroke={1.8} />
            <span className="flex-1">{label}</span>
            {soon && <span className="text-label text-text-dim">soon</span>}
          </NavItem>
        ))}
      </nav>
      <div className="flex-1" />
      <nav aria-label="Settings" className="mb-2.5 flex flex-col">
        <NavItem target={routes.settings} current={current === "settings"}>
          <IconSettings stroke={1.8} />
          Settings
        </NavItem>
      </nav>
      <div className="flex h-10 items-center gap-2.5 rounded-control border border-border bg-fill-faint pr-3 pl-1.5 text-body">
        <span className="flex size-[26px] items-center justify-center rounded-full bg-hue-1 text-[12px] font-bold text-frame">
          {org.slice(0, 1).toUpperCase()}
        </span>
        <span className="flex-1 truncate font-medium">{org}</span>
      </div>
    </aside>
  );
}

// The frames are 1200 px wide; on a large screen the column grows instead of leaving the island empty on both sides.
const width = {
  narrow: "w-full max-w-[712px] min-[1500px]:max-w-[900px]",
  wide: "w-full max-w-[880px] min-[1500px]:max-w-[1280px]",
} as const;

// The frame of every signed-in screen: sidebar, top bar (crumbs, title, actions) and the island panel with the
// content in a centred column, narrow (712px) for lists, wide (880px) for two columns and charts, both wider from 1500 px.
export function AppShell({
  current,
  crumbs,
  title,
  actions,
  width: w = "narrow",
  org = "Beyond the Bytes",
  children,
}: {
  current: NavKey;
  crumbs?: string;
  title: string;
  actions?: React.ReactNode;
  width?: keyof typeof width;
  org?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex h-dvh min-h-[600px] bg-frame text-text">
      <Sidebar current={current} org={org} />
      <div className="flex min-w-0 flex-1 flex-col pr-3 pb-3">
        <header className="flex h-[52px] shrink-0 items-center justify-between gap-4 pr-2.5 pl-[22px]">
          <div className="flex min-w-0 items-baseline gap-2.5 whitespace-nowrap">
            {crumbs && (
              <span className="text-[13px] text-text-muted">
                {crumbs}
                <span className="ml-2.5 text-text-dim">/</span>
              </span>
            )}
            <h1 className="text-[15px] font-semibold">{title}</h1>
          </div>
          <div className="flex items-center gap-2">{actions}</div>
        </header>
        <main className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto rounded-panel border border-border bg-surface pt-[22px] pb-6">
          <div className={cn("flex max-w-full flex-col gap-2.5", width[w])}>{children}</div>
        </main>
      </div>
    </div>
  );
}

// A guided flow (new project, import, restore) inside the panel layout: back "<" and crumbs in the header,
// steps centred under it, actions on the right.
export function FlowShell({
  crumbs = "Projects",
  title,
  back,
  steps,
  actions,
  org = "Beyond the Bytes",
  children,
}: {
  crumbs?: string;
  title: string;
  back: LinkTarget;
  steps?: React.ReactNode;
  actions?: React.ReactNode;
  org?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex h-dvh min-h-[600px] bg-frame text-text">
      <Sidebar current="projects" org={org} />
      <div className="flex min-w-0 flex-1 flex-col pr-3 pb-3">
        <header className="flex h-[52px] shrink-0 items-center justify-between gap-4 pr-2.5 pl-3">
          <div className="flex items-center gap-2.5 whitespace-nowrap">
            <Link
              {...back}
              aria-label="Back"
              className="flex size-[30px] items-center justify-center rounded-full bg-fill-faint text-text-2 hover:bg-fill"
            >
              <IconChevronLeft size={16} stroke={2} />
            </Link>
            <span className="text-[13px] text-text-muted">
              {crumbs}
              <span className="ml-2.5 text-text-dim">/</span>
            </span>
            <h1 className="text-[15px] font-semibold">{title}</h1>
          </div>
          <div className="flex items-center justify-end gap-2">{actions}</div>
        </header>
        <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-panel border border-border bg-surface">
          {steps && (
            <div className="flex shrink-0 justify-center border-b border-border py-4">{steps}</div>
          )}
          <main className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto pt-6 pb-6">
            {children}
          </main>
        </section>
      </div>
    </div>
  );
}

// Steps of a guided flow: number and name with a line between; earlier steps show as done.
export function WizardSteps({ steps, at }: { steps: ReadonlyArray<string>; at: number }) {
  return (
    <ol className="flex items-center gap-3 text-[13px]">
      {steps.map((step, i) => (
        <li key={step} className="flex items-center gap-3">
          {i > 0 && <span aria-hidden className="h-px w-10 bg-border-strong" />}
          <span
            aria-current={i === at ? "step" : undefined}
            className={cn(
              "flex items-center gap-2",
              i === at ? "font-semibold text-text" : "text-text-muted",
            )}
          >
            <span
              className={cn(
                "flex size-[22px] items-center justify-center rounded-full text-[12px] font-semibold",
                i < at && "bg-success-soft text-success",
                i === at && "bg-primary text-on-primary",
                i > at && "bg-fill text-text-muted",
              )}
            >
              {i + 1}
            </span>
            {step}
          </span>
        </li>
      ))}
    </ol>
  );
}

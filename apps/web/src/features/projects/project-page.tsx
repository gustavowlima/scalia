import type { Project } from "@scalia/contracts";
import { IconFolder } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type * as React from "react";
import { AppShell, EmptyState, ErrorNotice } from "@/components";
import { EnvDatabases } from "@/features/databases/env-databases";
import { EnvironmentsBody } from "@/features/environments/environments-screen";
import { NewEnvironment } from "@/features/environments/new-environment";
import { ServicesBody } from "@/features/environments/services-screen";
import { EnvSwitch, pickEnv } from "@/features/projects/env-switch";
import { OverviewBody } from "@/features/projects/overview-body";
import { projectOverviewQuery } from "@/features/projects/overview-query";
import { useProjectBySlug } from "@/features/projects/use-project";
import { routes } from "@/lib/routes";
import { toUiError } from "@/rpc/errors";

export type ProjectSection = "overview" | "environments" | "services";

// Frame of every project screen: crumbs, title, the environment selector and the project's views (S04, S05, S06).
// The URL names the project and, for services, the environment. A name the person cannot see is "Not found" (FR-047).
export function ProjectPage({
  slug,
  section,
  env,
}: {
  slug: string;
  section: ProjectSection;
  env?: string | undefined;
}) {
  const lookup = useProjectBySlug(slug);
  if (lookup.status === "loading") return <Frame title={slug}>Loading…</Frame>;
  if (lookup.status === "error") {
    return (
      <Frame title={slug}>
        <ErrorNotice error={lookup.error} />
      </Frame>
    );
  }
  if (lookup.status === "missing")
    return (
      <Frame title={slug}>
        <NotFound />
      </Frame>
    );
  return <Loaded project={lookup.value} section={section} env={env} />;
}

function Loaded({
  project,
  section,
  env,
}: {
  project: typeof Project.Type;
  section: ProjectSection;
  env: string | undefined;
}) {
  const overview = useQuery(projectOverviewQuery(project.id));
  if (overview.isError) {
    return (
      <Frame title={project.name}>
        <ErrorNotice error={toUiError(overview.error)} />
      </Frame>
    );
  }
  if (!overview.isSuccess) return <Frame title={project.name}>Loading…</Frame>;
  const data = overview.data;
  const chosen = data.envs.find((e) => e.name === env);
  if (section === "services") {
    if (chosen === undefined) {
      return (
        <Frame title={project.name} crumbs={project.name}>
          <NotFound />
        </Frame>
      );
    }
    return (
      <Frame
        title={chosen.name}
        crumbs={project.name}
        actions={<EnvSwitch projectSlug={project.slug} envs={data.envs} current={chosen.name} />}
      >
        <div className="flex w-full flex-col gap-8">
          <ServicesBody project={project} env={chosen} overview={data} />
          <EnvDatabases project={project} env={chosen} />
        </div>
      </Frame>
    );
  }
  if (section === "environments") {
    return (
      <Frame
        title={project.name}
        actions={<NewEnvironment projectId={project.id} />}
        tabs={<ProjectTabs slug={project.slug} section="environments" />}
      >
        <EnvironmentsBody projectSlug={project.slug} overview={data} />
      </Frame>
    );
  }
  return (
    <Frame
      title={project.name}
      actions={
        <EnvSwitch projectSlug={project.slug} envs={data.envs} current={pickEnv(data.envs, env)} />
      }
      tabs={<ProjectTabs slug={project.slug} section="overview" />}
    >
      <OverviewBody projectSlug={project.slug} overview={data} />
    </Frame>
  );
}

// The project's two phase-1 views (C-12): overview and environments.
function ProjectTabs({ slug, section }: { slug: string; section: "overview" | "environments" }) {
  const tab = "rounded-control px-3 py-1 text-small font-medium no-underline";
  return (
    <nav
      aria-label="Project views"
      className="flex gap-0.5 self-start rounded-control bg-fill-faint p-[3px]"
    >
      <Link
        {...routes.projectHome({ project: slug })}
        aria-current={section === "overview" ? "page" : undefined}
        className={
          section === "overview"
            ? `${tab} bg-fill-active text-text`
            : `${tab} text-text-muted hover:bg-fill hover:text-text`
        }
      >
        Overview
      </Link>
      <Link
        {...routes.environments({ project: slug })}
        aria-current={section === "environments" ? "page" : undefined}
        className={
          section === "environments"
            ? `${tab} bg-fill-active text-text`
            : `${tab} text-text-muted hover:bg-fill hover:text-text`
        }
      >
        Environments
      </Link>
    </nav>
  );
}

function Frame({
  title,
  crumbs = "Projects",
  actions,
  tabs,
  children,
}: {
  title: string;
  crumbs?: string;
  actions?: React.ReactNode;
  tabs?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <AppShell current="projects" crumbs={crumbs} title={title} actions={actions} width="wide">
      {tabs}
      {children}
    </AppShell>
  );
}

function NotFound() {
  return (
    <EmptyState
      icon={<IconFolder size={20} stroke={1.8} />}
      title="Not found"
      hint="There is nothing here that you can see. Check the name, or ask an admin of the project to add you."
    />
  );
}

import type { Project } from "@scalia/contracts";
import { IconFolder } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type * as React from "react";
import {
  AppShell,
  Button,
  EmptyState,
  ErrorNotice,
  RoleAction,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components";
import { EnvDatabases } from "@/features/databases/env-databases";
import { EnvironmentsBody } from "@/features/environments/environments-screen";
import { NewEnvironment } from "@/features/environments/new-environment";
import { ServicesBody } from "@/features/environments/services-screen";
import { EnvSwitch, pickEnv } from "@/features/projects/env-switch";
import { OverviewBody } from "@/features/projects/overview-body";
import { projectOverviewQuery } from "@/features/projects/overview-query";
import { ProjectDeploy } from "@/features/projects/project-deploy";
import type { ProjectOverview } from "@/features/projects/project-summary";
import { ProjectTabs } from "@/features/projects/project-tabs";
import { useProjectBySlug } from "@/features/projects/use-project";
import { routes } from "@/lib/routes";
import { roleAtLeast, useMyRole, useOrgId } from "@/lib/scope";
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
  const canDeploy = roleAtLeast(useMyRole(useOrgId(), project.id), "deployer");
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
        width="narrow"
        actions={
          // With no service yet, the one primary is the empty state's (as S11 and S15).
          !data.services.some((s) => s.envId === chosen.id) ? undefined : canDeploy ? (
            <Button asChild tone="primary" size="sm">
              <Link {...routes.newService({ project: project.slug, env: chosen.name })}>
                New service
              </Link>
            </Button>
          ) : (
            <RoleAction allowed={false} need="deployer">
              <Button tone="primary" size="sm">
                New service
              </Button>
            </RoleAction>
          )
        }
      >
        {/* EPtAtaYZsd: the narrow column with the tabs Services and Databases (Volumes and Settings are not in phase 1). */}
        <Tabs defaultValue="services" className="flex w-full flex-col">
          <TabsList aria-label="Environment views">
            <TabsTrigger value="services">Services</TabsTrigger>
            <TabsTrigger value="databases">Databases</TabsTrigger>
          </TabsList>
          <TabsContent value="services">
            <ServicesBody
              project={project}
              env={chosen}
              overview={data}
              action={
                <RoleAction allowed={canDeploy} need="deployer">
                  {canDeploy ? (
                    <Button asChild tone="primary" size="sm">
                      <Link {...routes.newService({ project: project.slug, env: chosen.name })}>
                        New service
                      </Link>
                    </Button>
                  ) : (
                    <Button tone="primary" size="sm">
                      New service
                    </Button>
                  )}
                </RoleAction>
              }
            />
          </TabsContent>
          <TabsContent value="databases" className="flex flex-col gap-2.5">
            <EnvDatabases project={project} env={chosen} />
          </TabsContent>
        </Tabs>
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
        <OverviewActions project={project} overview={data} env={env} canDeploy={canDeploy} />
      }
      tabs={<ProjectTabs slug={project.slug} section="overview" />}
    >
      <OverviewBody projectSlug={project.slug} overview={data} />
    </Frame>
  );
}

// voQ3RaajeS: the environment switch, then "Deploy" to a service of the environment it shows (specs/web-closing FR-004).
function OverviewActions({
  project,
  overview,
  env,
  canDeploy,
}: {
  project: typeof Project.Type;
  overview: ProjectOverview;
  env: string | undefined;
  canDeploy: boolean;
}) {
  const current = pickEnv(overview.envs, env);
  const envId = overview.envs.find((e) => e.name === current)?.id;
  return (
    <>
      <EnvSwitch projectSlug={project.slug} envs={overview.envs} current={current} />
      {current !== undefined && (
        <ProjectDeploy
          projectSlug={project.slug}
          env={current}
          services={overview.services.filter((s) => s.envId === envId)}
          canDeploy={canDeploy}
        />
      )}
    </>
  );
}

function Frame({
  title,
  crumbs = "Projects",
  actions,
  tabs,
  width = "wide",
  children,
}: {
  title: string;
  crumbs?: string;
  width?: "narrow" | "wide";
  actions?: React.ReactNode;
  tabs?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <AppShell current="projects" crumbs={crumbs} title={title} actions={actions} width={width}>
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

import type { OrgSummary } from "@scalia/contracts";
import { IconLayoutGrid } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AppShell,
  Avatar,
  EmptyState,
  ErrorNotice,
  GroupLabel,
  ListRow,
  ProjectRow,
  RowGroup,
  StatTile,
  Status,
} from "@/components";
import { alertsOf, deployStatusOf, recentDeploysOf } from "@/features/dashboard/dashboard-rules";
import {
  initialsOf,
  orderProjects,
  type ProjectCard,
  summarizeProject,
} from "@/features/projects/project-summary";
import { NewProjectButton } from "@/features/projects/projects-screen";
import { type ProjectEntry, useProjectList } from "@/features/projects/use-project-list";
import { routes } from "@/lib/routes";
import { roleAtLeast, useMyRole, useOrgId } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { toUiError } from "@/rpc/errors";
import { rpcQuery } from "@/rpc/query";

const RECENT = 5;

// S00 Dashboard (`/`, FR-031): four numbers, recent projects, open alerts, recent deploys. Problems come first.
export function DashboardScreen() {
  const orgId = useOrgId();
  const canCreate = roleAtLeast(useMyRole(orgId, undefined), "admin");
  const summary = useQuery({
    ...rpcQuery(["org.summary", orgId], (panel: Panel) =>
      panel["org.summary"]({ orgId: orgId ?? "" }),
    ),
    enabled: orgId !== undefined,
    retry: false,
  });
  const list = useProjectList();

  if (list.status === "error" || summary.isError) {
    return (
      <AppShell current="dashboard" title="Dashboard" width="wide">
        <ErrorNotice error={list.status === "error" ? list.error : toUiError(summary.error)} />
      </AppShell>
    );
  }
  if (list.status === "loading" || !summary.isSuccess) {
    return (
      <AppShell current="dashboard" title="Dashboard" width="wide">
        <p className="py-10 text-center text-body text-text-muted">Loading the dashboard…</p>
      </AppShell>
    );
  }
  return (
    <AppShell
      current="dashboard"
      title="Dashboard"
      width="wide"
      actions={
        list.entries.length > 0 ? (
          <NewProjectButton canCreate={canCreate} icon={false} />
        ) : undefined
      }
    >
      <DashboardBody summary={summary.data} entries={list.entries} canCreate={canCreate} />
    </AppShell>
  );
}

// The dashboard body, without the frame, so the rules and the rows are testable on their own.
export function DashboardBody({
  summary,
  entries,
  canCreate = false,
}: {
  summary: typeof OrgSummary.Type;
  entries: ReadonlyArray<ProjectEntry>;
  canCreate?: boolean;
}) {
  if (entries.length === 0) {
    return (
      <EmptyState
        icon={<IconLayoutGrid size={20} stroke={1.8} />}
        title="No projects yet"
        hint={
          canCreate
            ? "Run a Docker image to start. Scalia sets up the services for you."
            : "You have no project yet. Ask an admin to add you to one."
        }
        action={<NewProjectButton canCreate={canCreate} icon={false} />}
      />
    );
  }
  const cards: ProjectCard[] = entries.flatMap(({ project, overview }) =>
    overview === undefined ? [] : [summarizeProject(project, overview)],
  );
  const recent = orderProjects(cards).slice(0, RECENT);
  const alerts = alertsOf(entries);
  const deploys = recentDeploysOf(entries).slice(0, RECENT);
  const count = entries.length;
  return (
    <div className="flex w-full flex-col gap-4">
      <div className="grid grid-cols-4 gap-2.5">
        <StatTile
          label="Services"
          value={summary.services}
          hint={`in ${count} ${count === 1 ? "project" : "projects"}`}
        />
        <StatTile label="Healthy" value={summary.healthy} hint="passing health checks" />
        <StatTile
          label="Alerts"
          value={summary.alerts}
          tone={summary.alerts > 0 ? "danger" : "neutral"}
          hint="open"
        />
        <StatTile label="Servers" value={summary.servers} />
      </div>
      <div className="flex flex-col gap-2.5">
        <GroupLabel
          end={
            <Link {...routes.projects} className="font-semibold text-text-muted no-underline">
              All projects
            </Link>
          }
        >
          Recent projects
        </GroupLabel>
        <RowGroup>
          {recent.map((p) => (
            <Link
              key={p.id}
              {...routes.projectHome({ project: p.slug })}
              className="block no-underline"
            >
              <ProjectRow
                initials={initialsOf(p.slug)}
                name={p.name}
                envs={p.envs}
                summary={p.summary}
                state={p.state}
                {...(p.issue === undefined ? {} : { issue: p.issue })}
              />
            </Link>
          ))}
        </RowGroup>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div className="flex flex-col gap-2.5">
          <GroupLabel>Alerts · {summary.alerts}</GroupLabel>
          {summary.alerts === 0 ? (
            <p className="px-1 text-small text-text-muted">No open alerts.</p>
          ) : (
            <RowGroup>
              {/* The tile also counts servers that need attention; they are one row that opens Servers. */}
              {summary.alerts > alerts.length && (
                <Link {...routes.servers} className="block no-underline">
                  <ListRow
                    title={
                      summary.alerts - alerts.length === 1
                        ? "1 server needs attention"
                        : `${summary.alerts - alerts.length} servers need attention`
                    }
                    desc="Not answering, or drifted from its configuration"
                    trailing={<Status tone="danger">Servers</Status>}
                  />
                </Link>
              )}
              {alerts.map((a) => (
                <ListRow
                  key={a.key}
                  title={`${a.serviceName} failed its health check`}
                  desc={`${a.projectName} / ${a.envName} · release ${a.release.number}`}
                  trailing={<Status tone="danger">Failing</Status>}
                />
              ))}
            </RowGroup>
          )}
        </div>
        <div className="flex flex-col gap-2.5">
          <GroupLabel>Recent deploys</GroupLabel>
          {deploys.length === 0 ? (
            <p className="px-1 text-small text-text-muted">No deploys yet.</p>
          ) : (
            <RowGroup>
              {deploys.map((d) => {
                const status = deployStatusOf(d.release.status);
                return (
                  <ListRow
                    key={d.key}
                    lead={<Avatar initials={initialsOf(d.serviceName)} size={28} />}
                    title={`${d.serviceName} · release ${d.release.number}`}
                    desc={`${d.projectName} / ${d.envName}`}
                    trailing={<Status tone={status.tone}>{status.label}</Status>}
                  />
                );
              })}
            </RowGroup>
          )}
        </div>
      </div>
    </div>
  );
}

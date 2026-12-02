import { IconStack2 } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { Button, EmptyState, GroupLabel, RowGroup } from "@/components";
import { EnvRows } from "@/features/environments/env-rows";
import { ServiceRow } from "@/features/environments/services-screen";
import { type ProjectOverview, rollup } from "@/features/projects/project-summary";
import { ProjectStats } from "@/features/projects/projects-screen";
import { routes } from "@/lib/routes";

// S04 → Project overview: the environments with their state (C-12: no traffic or git source in phase 1).
export function OverviewBody({
  projectSlug,
  overview,
}: {
  projectSlug: string;
  overview: ProjectOverview;
}) {
  const count = overview.envs.length;
  const envName = new Map(overview.envs.map((e) => [e.id, e.name]));
  return (
    <div className="flex w-full flex-col gap-4">
      <ProjectStats totals={rollup(overview.services, overview.releases)} />
      <div className="grid items-start gap-4 min-[1100px]:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2.5">
          <GroupLabel
            end={
              <Link
                {...routes.environments({ project: projectSlug })}
                className="font-medium text-text no-underline hover:underline"
              >
                Manage
              </Link>
            }
          >
            Environments · {count}
          </GroupLabel>
          {count === 0 ? (
            <EmptyState
              icon={<IconStack2 size={20} stroke={1.8} />}
              title="No environments yet"
              hint="Create production or staging to deploy services into."
              action={
                <Button asChild tone="secondary" size="sm">
                  <Link {...routes.environments({ project: projectSlug })}>Open environments</Link>
                </Button>
              }
            />
          ) : (
            <EnvRows projectSlug={projectSlug} overview={overview} />
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
          <GroupLabel>Services · {overview.services.length}</GroupLabel>
          {overview.services.length === 0 ? (
            <p className="px-1 text-small text-text-muted">
              No services yet. Create one in an environment.
            </p>
          ) : (
            <RowGroup>
              {overview.services.map((s) => (
                <ServiceRow
                  key={s.id}
                  service={s}
                  overview={overview}
                  envName={envName.get(s.envId) ?? ""}
                />
              ))}
            </RowGroup>
          )}
        </div>
      </div>
    </div>
  );
}

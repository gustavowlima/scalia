import { IconStack2 } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { Button, EmptyState, GroupLabel } from "@/components";
import { EnvRows } from "@/features/environments/env-rows";
import type { ProjectOverview } from "@/features/projects/project-summary";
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
  return (
    <div className="flex w-full flex-col gap-2.5">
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
  );
}

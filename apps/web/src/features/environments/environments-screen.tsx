import { IconStack2 } from "@tabler/icons-react";
import { EmptyState, GroupLabel } from "@/components";
import { EnvRows } from "@/features/environments/env-rows";
import type { ProjectOverview } from "@/features/projects/project-summary";

// S05 Environments (`/p/$project/environments`). Listing is `viewer+`; creating is in the header (admin+, FR-040).
export function EnvironmentsBody({
  projectSlug,
  overview,
}: {
  projectSlug: string;
  overview: ProjectOverview;
}) {
  const count = overview.envs.length;
  return (
    <div className="flex w-full flex-col gap-2.5">
      <GroupLabel>Environments · {count}</GroupLabel>
      {count === 0 ? (
        <EmptyState
          icon={<IconStack2 size={20} stroke={1.8} />}
          title="No environments yet"
          hint="Create production or staging with New environment. Services deploy into an environment."
        />
      ) : (
        <EnvRows projectSlug={projectSlug} overview={overview} />
      )}
      <p className="px-1 text-small text-text-muted">
        Previews arrive in a later phase. They never inherit production secrets.
      </p>
    </div>
  );
}

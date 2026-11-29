import { Link } from "@tanstack/react-router";
import { ListRow, RowGroup, Status } from "@/components";
import {
  type ProjectOverview,
  pluralize,
  rollup,
  stateOf,
  stateStatus,
} from "@/features/projects/project-summary";
import { routes } from "@/lib/routes";

// Environments of a project with their state as one word (DESIGN.md: colour only for meaning).
export function EnvRows({
  projectSlug,
  overview,
}: {
  projectSlug: string;
  overview: ProjectOverview;
}) {
  return (
    <RowGroup>
      {overview.envs.map((env) => {
        const r = rollup(
          overview.services.filter((s) => s.envId === env.id),
          overview.releases,
        );
        const status = stateStatus(stateOf(r));
        return (
          <Link
            key={env.id}
            {...routes.envHome({ project: projectSlug, env: env.name })}
            className="block no-underline"
          >
            <ListRow
              title={env.name}
              desc={`${pluralize(r.count, "service", "services")} · ${env.kind === "preview" ? "preview" : "standard"}`}
              trailing={<Status tone={status.tone}>{status.label}</Status>}
            />
          </Link>
        );
      })}
    </RowGroup>
  );
}

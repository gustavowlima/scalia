import type { Environment, Project, Service } from "@scalia/contracts";
import { IconBox } from "@tabler/icons-react";
import type * as React from "react";
import { Avatar, EmptyState, GroupLabel, ListRow, RowGroup, Status } from "@/components";
import {
  currentRelease,
  initialsOf,
  type ProjectOverview,
  pluralize,
  serviceStatus,
} from "@/features/projects/project-summary";

// S06 Services of one environment (`/p/$project/e/$env`). Each row shows the current release and its state.
export function ServicesBody({
  env,
  overview,
  action,
}: {
  project: typeof Project.Type;
  env: typeof Environment.Type;
  overview: ProjectOverview;
  // "New service" (specs/web-closing FR-001): the empty state names the next action.
  action?: React.ReactNode;
}) {
  const services = overview.services.filter((s) => s.envId === env.id);
  return (
    <div className="flex w-full flex-col gap-2.5 pt-2.5">
      <GroupLabel>Services · {services.length}</GroupLabel>
      {services.length === 0 ? (
        <EmptyState
          icon={<IconBox size={20} stroke={1.8} />}
          title="No services yet"
          hint="A service runs one image. Create one here, then publish an image by digest to it."
          action={action}
        />
      ) : (
        <RowGroup>
          {services.map((s) => (
            <ServiceRow key={s.id} service={s} overview={overview} />
          ))}
        </RowGroup>
      )}
    </div>
  );
}

export function ServiceRow({
  service,
  overview,
  envName,
}: {
  service: typeof Service.Type;
  overview: ProjectOverview;
  envName?: string;
}) {
  const release = currentRelease(service.id, overview.releases);
  const status = serviceStatus(release);
  const desc =
    release === undefined
      ? "No release yet · publish an image by digest"
      : `Release ${release.number} · ${pluralize(service.replicas, "replica", "replicas")}`;
  const where = envName === undefined ? desc : `${envName} · ${desc}`;
  return (
    <ListRow
      lead={<Avatar initials={initialsOf(service.name)} size={28} />}
      title={service.name}
      desc={where}
      trailing={<Status tone={status.tone}>{status.label}</Status>}
    />
  );
}

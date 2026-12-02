import { IconLayoutGrid, IconPlus } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  AppShell,
  Button,
  EmptyState,
  ErrorNotice,
  GroupLabel,
  ProjectRow,
  RoleAction,
  RowGroup,
  SearchField,
  StatTile,
} from "@/components";
import {
  initialsOf,
  orderProjects,
  type ProjectCard,
  type Rollup,
  rollupOf,
  summarizeProject,
} from "@/features/projects/project-summary";
import { useProjectList } from "@/features/projects/use-project-list";
import { routes } from "@/lib/routes";
import { roleAtLeast, useMyRole, useOrgId } from "@/lib/scope";

// FR-040: creating a project needs admin+. Below that the action stays, disabled, with the role it needs (FR-016).
// The "+" is on the Projects frame (rbThO1EwAd) and not on the Dashboard one (9xI28jo4cm).
export function NewProjectButton({
  canCreate,
  icon = true,
}: {
  canCreate: boolean;
  icon?: boolean;
}) {
  if (!canCreate) {
    return (
      <RoleAction allowed={false} need="admin">
        <Button tone="primary" size="sm">
          {icon && <IconPlus />}
          New project
        </Button>
      </RoleAction>
    );
  }
  return (
    <Button asChild tone="primary" size="sm">
      <Link {...routes.newProject}>
        {icon && <IconPlus />}
        New project
      </Link>
    </Button>
  );
}

// Services, Healthy, Deploying, Failing across the projects (frame rbThO1EwAd). Undefined while an overview is loading,
// so a tile never shows a partial count. Only Failing takes colour, and only above zero.
export function ProjectStats({ totals }: { totals: Rollup | undefined }) {
  const value = (n: number | undefined) => n ?? "…";
  return (
    <div className="grid grid-cols-4 gap-2.5">
      <StatTile label="Services" value={value(totals?.count)} />
      <StatTile label="Healthy" value={value(totals?.healthy)} />
      <StatTile label="Deploying" value={value(totals?.deploying)} />
      <StatTile
        label="Failing"
        value={value(totals?.failing)}
        tone={(totals?.failing ?? 0) > 0 ? "danger" : "neutral"}
      />
    </div>
  );
}

// The list body: problems first, one neutral row per project. Empty names the next action (FR-015).
export function ProjectsList({
  projects,
  canCreate,
}: {
  projects: ReadonlyArray<ProjectCard>;
  canCreate: boolean;
}) {
  // S04 Filter (rbThO1EwAd): by name or slug, in the browser; the list is already the person's projects.
  const [filter, setFilter] = useState("");
  if (projects.length === 0) {
    return (
      <EmptyState
        icon={<IconLayoutGrid size={20} stroke={1.8} />}
        title="No projects yet"
        hint={
          canCreate
            ? "Run a Docker image to start. Scalia sets up the services for you."
            : "You have no project yet. Ask an admin to add you to one."
        }
        action={<NewProjectButton canCreate={canCreate} />}
      />
    );
  }
  const ordered = orderProjects(projects);
  const query = filter.trim().toLowerCase();
  const shown =
    query === ""
      ? ordered
      : ordered.filter((p) => p.name.toLowerCase().includes(query) || p.slug.includes(query));
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <GroupLabel>
          Needs attention first · {ordered.length} {ordered.length === 1 ? "project" : "projects"}
        </GroupLabel>
        <SearchField label="Filter" value={filter} onChange={setFilter} className="w-[220px]" />
      </div>
      {shown.length === 0 ? (
        <p className="px-1 py-6 text-center text-body text-text-muted">
          No project matches "{filter.trim()}".
        </p>
      ) : (
        <RowGroup>
          {shown.map((p) => (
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
      )}
    </>
  );
}

// S04 Projects (`/projects`). Lists only the projects the person has a role in (the panel filters, FR-021).
export function ProjectsScreen() {
  const canCreate = roleAtLeast(useMyRole(useOrgId(), undefined), "admin");
  const list = useProjectList();
  const cards: ProjectCard[] =
    list.status === "ready"
      ? list.entries.map(({ project, overview, overviewFailed }) =>
          overview !== undefined
            ? summarizeProject(project, overview)
            : {
                id: project.id,
                slug: project.slug,
                name: project.name,
                envs: "",
                summary: overviewFailed ? "Status unavailable" : "Loading…",
                state: "idle",
              },
        )
      : [];
  // An overview that failed to load leaves its project out of the counts; one still loading holds them back.
  const totals =
    list.status === "ready" &&
    list.entries.every((e) => e.overview !== undefined || e.overviewFailed)
      ? rollupOf(list.entries.flatMap((e) => (e.overview === undefined ? [] : [e.overview])))
      : undefined;

  return (
    <AppShell
      current="projects"
      title="Projects"
      actions={cards.length > 0 ? <NewProjectButton canCreate={canCreate} /> : undefined}
    >
      {list.status === "error" && <ErrorNotice error={list.error} />}
      {list.status === "loading" && (
        <p className="py-10 text-center text-body text-text-muted">Loading projects…</p>
      )}
      {list.status === "ready" && (
        <div className="flex w-full flex-col gap-2.5">
          {cards.length > 0 && <ProjectStats totals={totals} />}
          <ProjectsList projects={cards} canCreate={canCreate} />
        </div>
      )}
    </AppShell>
  );
}

import { IconLayoutGrid, IconPlus } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import {
  AppShell,
  Button,
  EmptyState,
  ErrorNotice,
  GroupLabel,
  ProjectRow,
  RoleAction,
  RowGroup,
} from "@/components";
import {
  initialsOf,
  orderProjects,
  type ProjectCard,
  summarizeProject,
} from "@/features/projects/project-summary";
import { useProjectList } from "@/features/projects/use-project-list";
import { routes } from "@/lib/routes";
import { roleAtLeast, useMyRole, useOrgId } from "@/lib/scope";

// FR-040: creating a project needs admin+. Below that the action stays, disabled, with the role it needs (FR-016).
export function NewProjectButton({ canCreate }: { canCreate: boolean }) {
  if (!canCreate) {
    return (
      <RoleAction allowed={false} need="admin">
        <Button tone="primary" size="sm">
          <IconPlus />
          New project
        </Button>
      </RoleAction>
    );
  }
  return (
    <Button asChild tone="primary" size="sm">
      <Link {...routes.newProject}>
        <IconPlus />
        New project
      </Link>
    </Button>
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
  return (
    <>
      <GroupLabel>
        Needs attention first · {ordered.length} {ordered.length === 1 ? "project" : "projects"}
      </GroupLabel>
      <RowGroup>
        {ordered.map((p) => (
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
      {list.status === "ready" && <ProjectsList projects={cards} canCreate={canCreate} />}
    </AppShell>
  );
}

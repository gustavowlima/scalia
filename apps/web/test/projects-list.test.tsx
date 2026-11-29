import { afterEach, expect, test } from "bun:test";
import { cleanup, screen } from "@testing-library/react";
import { orderProjects, type ProjectCard } from "@/features/projects/project-summary";
import { ProjectsList } from "@/features/projects/projects-screen";
import { renderInRouter } from "./router";

afterEach(cleanup);

const card = (slug: string, state: ProjectCard["state"], issue?: string): ProjectCard => ({
  id: slug,
  slug,
  name: slug,
  envs: "production",
  summary: "1 service",
  state,
  ...(issue === undefined ? {} : { issue }),
});

test("projects that need attention are listed first, then the rest by state @002-web @FR-021", () => {
  const ordered = orderProjects([
    card("customer-portal", "healthy"),
    card("data-sync", "idle"),
    card("checkout", "deploying"),
    card("billing-core", "degraded", "1 failing"),
  ]);
  expect(ordered.map((p) => p.slug)).toEqual([
    "billing-core",
    "checkout",
    "customer-portal",
    "data-sync",
  ]);
});

test("the list shows the ordered rows with their state words @002-web @FR-021", async () => {
  await renderInRouter(
    <ProjectsList
      canCreate
      projects={[card("customer-portal", "healthy"), card("billing-core", "degraded", "1 failing")]}
    />,
    "/projects",
  );
  const text = document.body.textContent ?? "";
  expect(text.indexOf("billing-core")).toBeLessThan(text.indexOf("customer-portal"));
  expect(text).toContain("1 failing");
  expect(text).toContain("Healthy");
});

test("an empty list names the next action, New project @002-web @FR-021", async () => {
  await renderInRouter(<ProjectsList canCreate projects={[]} />, "/projects");
  expect(screen.getByText("No projects yet")).toBeTruthy();
  expect(screen.getByRole("link", { name: "New project" }).getAttribute("href")).toBe(
    "/projects/new",
  );
});

test("a person below admin sees New project disabled, with the role it needs @002-web @FR-040", async () => {
  await renderInRouter(<ProjectsList canCreate={false} projects={[]} />, "/projects");
  const button = screen.getByRole("button", { name: "New project" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(screen.getAllByText("Needs admin").length).toBeGreaterThan(0);
});

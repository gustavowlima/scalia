import { NavTabs } from "@/components";
import { routes } from "@/lib/routes";

// The project's phase-1 views (C-12, UBly-SXe-X): overview, environments and secrets (S11). Members and Settings of
// the frame have no project screen yet.
export function ProjectTabs({
  slug,
  section,
}: {
  slug: string;
  section: "overview" | "environments" | "secrets";
}) {
  return (
    <NavTabs
      label="Project views"
      items={[
        {
          label: "Overview",
          target: routes.projectHome({ project: slug }),
          current: section === "overview",
        },
        {
          label: "Environments",
          target: routes.environments({ project: slug }),
          current: section === "environments",
        },
        {
          label: "Secrets",
          target: routes.projectSecrets({ project: slug }),
          current: section === "secrets",
        },
      ]}
    />
  );
}

import type { Environment } from "@scalia/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Segmented, SegmentedItem } from "@/components";
import { routes } from "@/lib/routes";

// The environment a project opens on when the URL names none (FR-021, DESIGN.md: default `production`).
export const DEFAULT_ENV = "production";

// The environment the selector shows: the one in the URL when it exists, else production, else the first one.
export const pickEnv = (
  envs: ReadonlyArray<typeof Environment.Type>,
  requested?: string,
): string | undefined => {
  const names = envs.map((e) => e.name);
  if (requested !== undefined && names.includes(requested)) return requested;
  if (names.includes(DEFAULT_ENV)) return DEFAULT_ENV;
  return names[0];
};

// Top of every project page: picks the environment and opens its services (`/p/$project/e/$env`).
export function EnvSwitch({
  projectSlug,
  envs,
  current,
}: {
  projectSlug: string;
  envs: ReadonlyArray<typeof Environment.Type>;
  current: string | undefined;
}) {
  const navigate = useNavigate();
  if (envs.length === 0 || current === undefined) return null;
  return (
    <Segmented
      aria-label="Environment"
      value={current}
      onValueChange={(env) => void navigate(routes.envHome({ project: projectSlug, env }))}
    >
      {envs.map((e) => (
        <SegmentedItem key={e.id} value={e.name} aria-label={e.name}>
          {e.name}
        </SegmentedItem>
      ))}
    </Segmented>
  );
}

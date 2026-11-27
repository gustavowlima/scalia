// Project, environment and service rules (T036). Pure functions: RPC handlers and database wiring call them later.
import { Conflict, InUse, ValidationError } from "@scalia/contracts";
import { Port, Replicas, Slug } from "@scalia/domain";
import { Schema } from "effect";

export type Refusal = ValidationError | Conflict | InUse;

export type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: Refusal };

export type EnvironmentKind = "standard" | "preview";

export type HealthCheck = {
  readonly path: string;
  readonly intervalSeconds: number;
  readonly timeoutSeconds: number;
  readonly threshold: number;
};

// data-model.md sets replicas >= 1 and no upper bound. 30 is the cap assumed here until one is decided.
export const MAX_REPLICAS = 30;

const NAME_MAX_CHARACTERS = 80;
const CONTROL_CHARACTER = /\p{Cc}/u;
// A preview environment takes the name of a branch or change; these names would pass for production.
const PRODUCTION_NAMES = new Set(["prod", "production"]);

const accept = <T>(value: T): Outcome<T> => ({ ok: true, value });
const refuse = (error: Refusal): Outcome<never> => ({ ok: false, error });

const conflictIf = (taken: boolean, cause: string, fix: string): Outcome<null> =>
  taken ? refuse(new Conflict({ cause, fix })) : accept(null);

const slugError = (field: string, value: string): ValidationError | null =>
  Schema.is(Slug)(value)
    ? null
    : new ValidationError({
        field,
        cause: `${field} "${value}" must be 3 to 40 characters of lowercase letters, digits and hyphens`,
        fix: `Use a ${field} such as my-app`,
      });

// Project and environment names are free text: 1 to 80 characters, no control characters.
const nameError = (field: string, name: string): ValidationError | null => {
  const length = Array.from(name).length;
  if (length < 1 || length > NAME_MAX_CHARACTERS)
    return new ValidationError({
      field,
      cause: `${field} has ${length} characters, the limit is 1 to ${NAME_MAX_CHARACTERS}`,
      fix: `Use a ${field} between 1 and ${NAME_MAX_CHARACTERS} characters`,
    });
  if (CONTROL_CHARACTER.test(name))
    return new ValidationError({
      field,
      cause: `${field} contains a control character such as a tab or line break`,
      fix: `Remove the control characters from the ${field}`,
    });
  return null;
};

const healthPathError = (path: string): ValidationError | null => {
  if (!path.startsWith("/"))
    return new ValidationError({
      field: "healthCheck.path",
      cause: `health check path "${path}" does not start with "/"`,
      fix: 'Use an absolute path such as "/healthz"',
    });
  if (/[\s"']/.test(path))
    return new ValidationError({
      field: "healthCheck.path",
      cause: `health check path "${path}" contains whitespace or a quote`,
      fix: "Use a path with no spaces or quotes, such as /healthz",
    });
  return null;
};

export type ProjectDraft = { readonly orgId: string; readonly name: string; readonly slug: string };

// The id is assigned when the row is inserted, so the draft has none yet.
export const createProject = (input: {
  readonly orgId: string;
  readonly name: string;
  readonly slug: string;
}): Outcome<ProjectDraft> => {
  const slug = slugError("slug", input.slug);
  if (slug) return refuse(slug);
  const name = nameError("name", input.name);
  if (name) return refuse(name);
  return accept({ orgId: input.orgId, name: input.name, slug: input.slug });
};

// Slugs are unique per organization, so the same slug may exist in another organization.
export const checkProjectSlugFree = (
  existing: ReadonlyArray<{ readonly orgId: string; readonly slug: string }>,
  orgId: string,
  slug: string,
): Outcome<null> =>
  conflictIf(
    existing.some((project) => project.orgId === orgId && project.slug === slug),
    `slug "${slug}" is already used by a project in this organization`,
    "Choose another slug for the project",
  );

export type EnvironmentDraft = {
  readonly projectId: string;
  readonly name: string;
  readonly kind: EnvironmentKind;
};

export const createEnvironment = (input: {
  readonly projectId: string;
  readonly name: string;
  readonly kind: EnvironmentKind;
}): Outcome<EnvironmentDraft> => {
  const name = nameError("name", input.name);
  if (name) return refuse(name);
  if (input.kind === "preview" && PRODUCTION_NAMES.has(input.name.trim().toLowerCase()))
    return refuse(
      new ValidationError({
        field: "name",
        cause: `a preview environment cannot be named "${input.name}", that is the production name`,
        fix: 'Name the preview after its branch or change, for example "pr-42"',
      }),
    );
  return accept({ projectId: input.projectId, name: input.name, kind: input.kind });
};

export const checkEnvironmentNameFree = (
  existing: ReadonlyArray<{ readonly projectId: string; readonly name: string }>,
  projectId: string,
  name: string,
): Outcome<null> =>
  conflictIf(
    existing.some(
      (environment) => environment.projectId === projectId && environment.name === name,
    ),
    `environment "${name}" already exists in this project`,
    "Choose another name for the environment",
  );

export type ServiceDraft = {
  readonly envId: string;
  readonly name: string;
  readonly port: number;
  readonly replicas: number;
  readonly healthCheck: HealthCheck;
  readonly resourceClass: string;
  readonly exposed: boolean;
};

export const createService = (input: {
  readonly envId: string;
  readonly name: string;
  readonly port: number;
  readonly replicas: number;
  readonly healthCheck: HealthCheck;
  readonly resourceClass: string;
  readonly exposed: boolean;
}): Outcome<ServiceDraft> => {
  const name = slugError("name", input.name);
  if (name) return refuse(name);
  if (!Schema.is(Port)(input.port))
    return refuse(
      new ValidationError({
        field: "port",
        cause: `port ${input.port} is outside 1 to 65535`,
        fix: "Use the port the process listens on, between 1 and 65535",
      }),
    );
  if (!Schema.is(Replicas)(input.replicas) || input.replicas > MAX_REPLICAS)
    return refuse(
      new ValidationError({
        field: "replicas",
        cause: `replicas ${input.replicas} must be a whole number from 1 to ${MAX_REPLICAS}`,
        fix: `Set replicas between 1 and ${MAX_REPLICAS}`,
      }),
    );
  const path = healthPathError(input.healthCheck.path);
  if (path) return refuse(path);
  // No resource classes are named in data-model.md yet, so any slug is accepted.
  const resourceClass = slugError("resourceClass", input.resourceClass);
  if (resourceClass) return refuse(resourceClass);
  return accept({ ...input });
};

export const checkServiceNameFree = (
  existing: ReadonlyArray<{ readonly envId: string; readonly name: string }>,
  envId: string,
  name: string,
): Outcome<null> =>
  conflictIf(
    existing.some((service) => service.envId === envId && service.name === name),
    `service "${name}" already exists in this environment`,
    "Choose another name for the service",
  );

// runningServiceIds lists the running services under the project or environment being deleted.
export const checkDeletable = (
  scope: "project" | "environment",
  id: string,
  runningServiceIds: ReadonlyArray<string>,
): Outcome<null> =>
  runningServiceIds.length === 0
    ? accept(null)
    : refuse(
        new InUse({
          cause: `${scope} "${id}" has ${runningServiceIds.length} running service(s): ${runningServiceIds.join(", ")}`,
          fix: `Stop the running services first, then delete the ${scope}`,
        }),
      );

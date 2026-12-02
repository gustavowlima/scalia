import { IconBrandDocker, IconCheck } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  Button,
  Callout,
  ErrorNotice,
  Field,
  FlowShell,
  GroupLabel,
  Input,
  OperationPhases,
  RoleAction,
  SourceTile,
  WizardSteps,
} from "@/components";
import {
  digestOf,
  isSlug,
  pendingItems,
  repositoryOf,
  slugFrom,
} from "@/features/new-project/new-project-rules";
import { refusalText } from "@/lib/refusal";
import { routes } from "@/lib/routes";
import { toUiError, type UiError } from "@/rpc/errors";

// The panel calls the flow makes, in order. The screen binds them to the panel; tests bind fakes.
export type NewProjectApi = {
  readonly createProject: (input: {
    orgId: string;
    name: string;
    slug: string;
  }) => Promise<{ id: string; slug: string }>;
  readonly createEnvironment: (input: {
    projectId: string;
    name: string;
  }) => Promise<{ id: string }>;
  readonly createService: (input: {
    envId: string;
    name: string;
    port: number;
    replicas: number;
    healthPath: string;
  }) => Promise<{ id: string }>;
  readonly deploy: (input: {
    serviceId: string;
    imageDigest: string;
    // spec 003 (FR-001): the repository the digest belongs to.
    repository: string;
  }) => Promise<{ id: string; phase: string }>;
  readonly watchOperation: (operationId: string, onPhase: (phase: string) => void) => () => void;
};

// Phase 1 creates the first environment under this name; the spec and DESIGN.md default to it.
const FIRST_ENV = "production";
const STEPS = ["Source", "Configure", "Deploy"] as const;

// The phases of a deploy in order (C-05: no build step for a digest), with the words the screen shows.
const PHASES = [
  { name: "pending", label: "Waiting for a server" },
  { name: "scaling_new", label: "Starting replicas" },
  { name: "health_wait", label: "Waiting for health checks" },
  { name: "shifting_traffic", label: "Moving traffic to the new release" },
  { name: "done", label: "Live" },
];

type Created = { projectId?: string; envId?: string; serviceId?: string; operationId?: string };

// S-flow New project (FR-035): Source (Docker image by digest) → Configure (pending items block Deploy) → Deploy.
// The ids of what is already created are kept, so a failed step is retried without repeating the ones before it.
export function NewProjectFlow({
  api,
  orgId,
  canCreate,
}: {
  api: NewProjectApi;
  orgId: string;
  canCreate: boolean;
}) {
  const [step, setStep] = useState(0);
  const [image, setImage] = useState("");
  const [name, setName] = useState("");
  const [slugEdited, setSlugEdited] = useState<string | undefined>(undefined);
  const [port, setPort] = useState("8080");
  const [replicas, setReplicas] = useState("1");
  const [healthPath, setHealthPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiError | undefined>(undefined);
  const [created, setCreated] = useState<Created>({});
  const [phase, setPhase] = useState<string | undefined>(undefined);

  const digest = digestOf(image);
  const slug = slugEdited ?? slugFrom(name);
  const pending = pendingItems({ name, slug, healthPath });
  const slugError = error?.tag === "SlugTaken" ? error : undefined;
  const operationId = created.operationId;

  // Follows the deploy until the panel says it is live or rolled back (FR-013: the screen only says "live" when it is).
  useEffect(() => {
    if (operationId === undefined) return;
    return api.watchOperation(operationId, setPhase);
  }, [api, operationId]);

  const deploy = async () => {
    if (digest === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      const projectId =
        created.projectId ?? (await api.createProject({ orgId, name: name.trim(), slug })).id;
      setCreated((c) => ({ ...c, projectId }));
      const envId =
        created.envId ?? (await api.createEnvironment({ projectId, name: FIRST_ENV })).id;
      setCreated((c) => ({ ...c, envId }));
      const serviceId =
        created.serviceId ??
        (
          await api.createService({
            envId,
            name: slug,
            port: Number(port),
            replicas: Number(replicas),
            healthPath: healthPath.trim(),
          })
        ).id;
      setCreated((c) => ({ ...c, serviceId }));
      const repository = repositoryOf(image);
      if (repository === undefined) return;
      const operation = await api.deploy({ serviceId, imageDigest: digest, repository });
      setCreated((c) => ({ ...c, operationId: operation.id }));
      setPhase(operation.phase);
      setStep(2);
    } catch (e) {
      setError(toUiError(e));
    } finally {
      setBusy(false);
    }
  };

  const actions =
    step === 0 ? (
      <Button tone="primary" size="sm" disabled={digest === undefined} onClick={() => setStep(1)}>
        Continue
      </Button>
    ) : step === 1 ? (
      <RoleAction allowed={canCreate} need="admin">
        <Button
          tone="primary"
          size="sm"
          disabled={pending.length > 0 || busy}
          onClick={() => void deploy()}
        >
          {busy ? "Deploying…" : "Deploy"}
        </Button>
      </RoleAction>
    ) : phase === "done" ? (
      <Button asChild tone="secondary" size="sm">
        <Link {...routes.projectHome({ project: slug })}>Go to project</Link>
      </Button>
    ) : undefined;

  return (
    <FlowShell
      title="New project"
      back={routes.projects}
      actions={actions}
      steps={<WizardSteps steps={STEPS} at={step} />}
    >
      {step === 0 && (
        <SourceStep
          image={image}
          onImage={setImage}
          digestError={image.trim() !== "" && digest === undefined}
        />
      )}
      {step === 1 && (
        <ConfigureStep
          name={name}
          onName={setName}
          slug={slug}
          onSlug={setSlugEdited}
          slugError={slugError}
          port={port}
          onPort={setPort}
          replicas={replicas}
          onReplicas={setReplicas}
          healthPath={healthPath}
          onHealthPath={setHealthPath}
          pending={pending}
          error={slugError === undefined ? error : undefined}
        />
      )}
      {step === 2 && <DeployStep slug={slug} phase={phase} />}
    </FlowShell>
  );
}

function SourceStep({
  image,
  onImage,
  digestError,
}: {
  image: string;
  onImage: (value: string) => void;
  digestError: boolean;
}) {
  return (
    <div className="flex w-[752px] max-w-full flex-col gap-6 px-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-title font-semibold">Where does your code come from?</h2>
        <p className="text-small text-text-muted">
          Pick a source. You name the project and set up its service in the next step.
        </p>
      </div>
      {/* The frame's four-column grid: GitHub, Template and Compose are not in phase 1, the tile keeps its width. */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SourceTile
          icon={<IconBrandDocker size={18} stroke={1.8} />}
          title="Docker image"
          hint="Built by your CI"
          chosen
        />
      </div>
      <Field
        id="image"
        label="Image"
        hint={
          digestError
            ? undefined
            : "Phase one deploys by digest: use the one your CI prints after the push."
        }
        error={
          digestError
            ? "Tags can change under you. Use the digest your CI prints after the push (…@sha256:…)."
            : undefined
        }
      >
        <Input
          id="image"
          value={image}
          onChange={(e) => onImage(e.target.value)}
          aria-invalid={digestError ? true : undefined}
          placeholder="registry.btb.dev/app@sha256:…"
          className="font-mono"
        />
      </Field>
    </div>
  );
}

function ConfigureStep({
  name,
  onName,
  slug,
  onSlug,
  slugError,
  port,
  onPort,
  replicas,
  onReplicas,
  healthPath,
  onHealthPath,
  pending,
  error,
}: {
  name: string;
  onName: (value: string) => void;
  slug: string;
  onSlug: (value: string) => void;
  slugError: UiError | undefined;
  port: string;
  onPort: (value: string) => void;
  replicas: string;
  onReplicas: (value: string) => void;
  healthPath: string;
  onHealthPath: (value: string) => void;
  pending: string[];
  error: UiError | undefined;
}) {
  const slugMessage = slugError
    ? refusalText(slugError)
    : slug !== "" && !isSlug(slug)
      ? "Use 3 to 40 lowercase letters, digits or hyphens."
      : undefined;
  return (
    <div className="flex w-[752px] max-w-full flex-col gap-5 px-4">
      {error && <ErrorNotice error={error} />}
      {pending.length > 0 && (
        <Callout tone="warning">
          {pending.map((item) => (
            <span key={item} className="block">
              {item}
            </span>
          ))}
        </Callout>
      )}
      <section className="flex flex-col gap-2.5" aria-label="Project">
        <GroupLabel>Project</GroupLabel>
        <div className="flex flex-col gap-4 rounded-card border border-border bg-card p-4">
          <Field id="project-name" label="Project name">
            <Input id="project-name" value={name} onChange={(e) => onName(e.target.value)} />
          </Field>
          <Field
            id="slug"
            label="Slug"
            hint={
              slugMessage
                ? undefined
                : "Lowercase letters, digits and hyphens. It is the name in URLs."
            }
            error={slugMessage}
          >
            <Input
              id="slug"
              value={slug}
              onChange={(e) => onSlug(e.target.value)}
              aria-invalid={slugMessage ? true : undefined}
              className="font-mono"
            />
          </Field>
          <p className="text-small text-text-muted">Environment: {FIRST_ENV}</p>
        </div>
      </section>
      <section className="flex flex-col gap-2.5" aria-label="Service">
        <GroupLabel>Service</GroupLabel>
        <div className="flex flex-col gap-4 rounded-card border border-border bg-card p-4">
          <div className="grid grid-cols-2 gap-4">
            <Field id="port" label="Port">
              <Input
                id="port"
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => onPort(e.target.value)}
              />
            </Field>
            <Field id="replicas" label="Replicas">
              <Input
                id="replicas"
                type="number"
                min={1}
                value={replicas}
                onChange={(e) => onReplicas(e.target.value)}
              />
            </Field>
          </div>
          <Field
            id="health-path"
            label="Health check path"
            hint="A path that answers 200 when the service is ready, such as /healthz."
          >
            <Input
              id="health-path"
              value={healthPath}
              onChange={(e) => onHealthPath(e.target.value)}
              placeholder="/healthz"
              className="font-mono"
            />
          </Field>
        </div>
      </section>
    </div>
  );
}

export function DeployStep({ slug, phase }: { slug: string; phase: string | undefined }) {
  const live = phase === "done";
  const rolling = phase === "rolling_back";
  // The first release of a new project failed its health check: there is no earlier release, so nothing serves yet.
  const failed = phase === "rolled_back";
  // WCBu52Sjth: done is one calm confirmation, centred, with no list of phases left on screen.
  if (live) {
    return (
      <div className="flex w-[752px] max-w-full flex-col items-center gap-2 px-4 pt-2 text-center">
        <span className="flex size-[52px] items-center justify-center rounded-full bg-success-soft text-success">
          <IconCheck size={24} stroke={2} />
        </span>
        <h2 className="mt-1 text-title font-semibold">{slug} is live</h2>
        <p className="text-small text-text-muted">
          Release 1 serves traffic in production. Open the project to see it.
        </p>
      </div>
    );
  }
  return (
    <div className="flex w-[752px] max-w-full flex-col gap-6 px-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-title font-semibold">
          {failed ? `${slug} did not start` : `Deploying ${slug}`}
        </h2>
        <p className="text-small text-text-muted">
          You can close this screen. The deploy keeps going and shows up in the project.
        </p>
      </div>
      {rolling && (
        <Callout tone="danger">
          The new release failed its health check. Rolling back; the previous release keeps serving.
        </Callout>
      )}
      {failed && (
        <Callout tone="danger">
          The first release failed its health check, so nothing serves yet. Read its logs on the
          service page, fix the image, then deploy again.
        </Callout>
      )}
      <OperationPhases phases={PHASES} current={phase ?? "pending"} failed={rolling || failed} />
    </div>
  );
}

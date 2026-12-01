import type { ServiceCreateRequest } from "@scalia/contracts";
import { Link } from "@tanstack/react-router";
import type * as React from "react";
import { useState } from "react";
import {
  AppShell,
  Button,
  ErrorNotice,
  Field,
  GroupLabel,
  Input,
  OptionCard,
  RadioGroup,
  RoleAction,
} from "@/components";
import { isSlug } from "@/features/new-project/new-project-rules";
import {
  customClassErrors,
  portError,
  replicasError,
  secondsError,
} from "@/features/services/validate";
import { refusalText } from "@/lib/refusal";
import type { LinkTarget } from "@/lib/routes";
import { toUiError, type UiError } from "@/rpc/errors";

// The classes the frame offers (mjDSueiRFU). Sizes are the API's (packages/domain/src/resource-classes.ts); nano, micro
// and large stay on the CLI (specs/web-closing).
const CLASSES = [
  { value: "small", title: "Small", hint: "500 m CPU · 512 MiB" },
  { value: "medium", title: "Medium", hint: "1000 m CPU · 1024 MiB" },
  { value: "custom", title: "Custom", hint: "100–4000 m · 128–8192 MiB" },
] as const;
type ClassName = (typeof CLASSES)[number]["value"];

export type NewServiceInput = Omit<ServiceCreateRequest, "envId" | "idempotencyKey">;

// The field errors the frame shows, checked before the request (FR-002). Undefined means the field is fine.
export const newServiceErrors = (v: {
  name: string;
  port: string;
  replicas: string;
  healthPath: string;
  timeout: string;
  resourceClass: ClassName;
  cpu: string;
  memory: string;
}): {
  readonly name?: string | undefined;
  readonly port?: string | undefined;
  readonly replicas?: string | undefined;
  readonly healthPath?: string | undefined;
  readonly timeout?: string | undefined;
  readonly cpu?: string | undefined;
  readonly memory?: string | undefined;
} => ({
  name:
    v.name !== "" && !isSlug(v.name)
      ? "Use 3 to 40 lowercase letters, digits or hyphens."
      : undefined,
  port: portError(v.port),
  replicas: replicasError(v.replicas),
  healthPath:
    v.healthPath === "" || v.healthPath.startsWith("/")
      ? undefined
      : "Start the path with /, such as /healthz.",
  timeout: secondsError(v.timeout),
  ...(v.resourceClass === "custom"
    ? customClassErrors({ cpuMillicores: Number(v.cpu), memoryMb: Number(v.memory) })
    : {}),
});

// S06 New service (mjDSueiRFU, FR-001 to FR-003): name, runtime and resource class of a service in an existing
// environment. Creating needs deployer+ (FR-041). A refusal that names a field is shown on it, any other above the form.
export function NewServiceForm({
  crumbs,
  canCreate,
  cancel,
  onCreate,
}: {
  crumbs: string;
  canCreate: boolean;
  cancel: LinkTarget;
  onCreate: (input: NewServiceInput) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [port, setPort] = useState("8080");
  const [replicas, setReplicas] = useState("1");
  const [healthPath, setHealthPath] = useState("");
  const [timeout, setTimeoutValue] = useState("2");
  const [resourceClass, setResourceClass] = useState<ClassName>("small");
  const [cpu, setCpu] = useState("500");
  const [memory, setMemory] = useState("512");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<UiError | undefined>(undefined);

  const local = newServiceErrors({
    name,
    port,
    replicas,
    healthPath,
    timeout,
    resourceClass,
    cpu,
    memory,
  });
  // SlugTaken and a ValidationError on the name land on the name; another field refusal on that field.
  const onField = (field: string) =>
    refusal !== undefined &&
    (refusal.field === field || (field === "name" && refusal.tag === "SlugTaken"))
      ? refusalText(refusal)
      : undefined;
  const elsewhere =
    refusal !== undefined &&
    refusal.tag !== "SlugTaken" &&
    !["name", "port", "replicas", "healthCheck"].includes(refusal.field ?? "")
      ? refusal
      : undefined;
  const ready =
    name !== "" && healthPath !== "" && Object.values(local).every((e) => e === undefined);

  const submit = async () => {
    setBusy(true);
    setRefusal(undefined);
    try {
      await onCreate({
        name,
        port: Number(port),
        replicas: Number(replicas),
        exposed: true,
        healthCheck: {
          path: healthPath,
          intervalSeconds: 10,
          timeoutSeconds: Number(timeout),
          threshold: 3,
        },
        resourceClass,
        ...(resourceClass === "custom"
          ? { cpuMillicores: Number(cpu), memoryMb: Number(memory) }
          : {}),
      });
    } catch (error) {
      setRefusal(toUiError(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell
      current="projects"
      crumbs={crumbs}
      title="New service"
      actions={
        <>
          <Button asChild tone="ghost" size="sm">
            <Link {...cancel}>Cancel</Link>
          </Button>
          <RoleAction allowed={canCreate} need="deployer">
            <Button
              tone="primary"
              size="sm"
              disabled={!ready || busy}
              onClick={() => void submit()}
            >
              {busy ? "Creating…" : "Create service"}
            </Button>
          </RoleAction>
        </>
      }
    >
      <div className="flex w-full flex-col gap-2.5 pb-[22px]">
        {elsewhere && <ErrorNotice error={elsewhere} />}
        <GroupLabel>Identity</GroupLabel>
        <Section>
          <Field
            id="service-name"
            label="Name"
            hint={
              local.name || onField("name")
                ? undefined
                : "Lowercase letters, digits and hyphens. It is the name in URLs."
            }
            error={local.name ?? onField("name")}
          >
            <Input
              id="service-name"
              value={name}
              placeholder="fraud-score"
              onChange={(e) => setName(e.target.value)}
              aria-invalid={local.name || onField("name") ? true : undefined}
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
        </Section>
        <GroupLabel>Runtime</GroupLabel>
        <Section>
          <div className="grid grid-cols-2 gap-x-3.5 gap-y-4">
            <NumberField
              id="service-port"
              label="Port"
              value={port}
              onChange={setPort}
              error={local.port ?? onField("port")}
            />
            <NumberField
              id="service-replicas"
              label="Replicas"
              value={replicas}
              onChange={setReplicas}
              error={local.replicas ?? onField("replicas")}
            />
            <Field
              id="service-health"
              label="Health check"
              hint={local.healthPath ? undefined : "GET on this path must answer 200."}
              error={local.healthPath ?? onField("healthCheck")}
            >
              <Input
                id="service-health"
                value={healthPath}
                placeholder="/healthz"
                onChange={(e) => setHealthPath(e.target.value)}
                aria-invalid={local.healthPath ? true : undefined}
                className="font-mono"
              />
            </Field>
            <NumberField
              id="service-timeout"
              label="Timeout (seconds)"
              value={timeout}
              onChange={setTimeoutValue}
              error={local.timeout}
            />
          </div>
        </Section>
        <GroupLabel>Resource class</GroupLabel>
        <RadioGroup
          aria-label="Resource class"
          value={resourceClass}
          onValueChange={(v) => setResourceClass(v as ClassName)}
          className="grid-cols-3"
        >
          {CLASSES.map((c) => (
            <OptionCard key={c.value} value={c.value} title={c.title} hint={c.hint} />
          ))}
        </RadioGroup>
        {resourceClass === "custom" && (
          <Section>
            <div className="grid grid-cols-2 gap-x-3.5 gap-y-4">
              <NumberField
                id="service-cpu"
                label="CPU (millicores)"
                value={cpu}
                onChange={setCpu}
                error={local.cpu ?? onField("cpuMillicores")}
              />
              <NumberField
                id="service-memory"
                label="Memory (MiB)"
                value={memory}
                onChange={setMemory}
                error={local.memory ?? onField("memoryMb")}
              />
            </div>
          </Section>
        )}
      </div>
    </AppShell>
  );
}

function Section({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-4 rounded-card border border-border bg-card p-4">
      {children}
    </div>
  );
}

function NumberField({
  id,
  label,
  value,
  onChange,
  error,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error: string | undefined;
}) {
  return (
    <Field id={id} label={label} error={error}>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
      />
    </Field>
  );
}

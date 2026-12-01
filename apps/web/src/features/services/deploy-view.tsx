import { IconPackage } from "@tabler/icons-react";
import type * as React from "react";
import { type FormEvent, useState } from "react";
import {
  Button,
  Callout,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  OperationPhases,
  RoleAction,
} from "@/components";
import { DEPLOY_PHASES, isRollingBack } from "@/features/services/phases";
import { isImageDigest } from "@/features/services/validate";
import { refusalText } from "@/lib/refusal";
import { dayTime } from "@/lib/when";
import type { UiError } from "@/rpc/errors";

// The short form the frames show: sha256:9f2c41e8…a2b4c. The full digest is in the field and in the release list.
export const shortDigest = (digest: string): string => {
  const hex = digest.replace(/^sha256:/, "");
  return hex.length > 13 ? `sha256:${hex.slice(0, 8)}…${hex.slice(-5)}` : digest;
};

// FR-022 / C-03: publish an image by digest. A tag is refused on the field before the request. The server's
// ImageNotDigest (or a ValidationError on the digest) is shown on the field with the cause and fix it sent (C-06).
export function DeployImageForm({
  canDeploy,
  pending,
  refusal,
  tone = "primary",
  cancel,
  onSubmit,
}: {
  // In a dialog, its Cancel goes on the button row, left of the submit (as every dialog's actions).
  cancel?: React.ReactNode;
  canDeploy: boolean;
  pending: boolean;
  refusal?: UiError | undefined;
  // Primary in the header; secondary inside the drawer, where Save is the one primary button.
  tone?: "primary" | "secondary" | undefined;
  // The digest and the repository it belongs to (spec 003, FR-001): the field takes the reference repository@sha256:….
  onSubmit: (digest: string, repository: string) => void;
}) {
  const [value, setValue] = useState("");
  const [local, setLocal] = useState<string | undefined>(undefined);
  const onField =
    refusal && (refusal.tag === "ImageNotDigest" || refusal.field === "imageDigest")
      ? refusal
      : undefined;
  const elsewhere = refusal && !onField ? refusal : undefined;
  const fieldError = local ?? (onField ? refusalText(onField) : undefined);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const reference = value.trim();
    // The reference is repository@digest: the repository is everything before the last @. A value with no @ has no
    // repository, so it is refused as a tag, the same as before.
    const at = reference.lastIndexOf("@");
    const digest = at > 0 ? reference.slice(at + 1) : reference;
    const repository = at > 0 ? reference.slice(0, at) : "";
    if (!isImageDigest(digest)) {
      setLocal(`Scalia deploys by digest. "${digest}" is a tag, not a digest.`);
      return;
    }
    // A digest alone names no repository, and a release records the repository its digest belongs to (spec 003, FR-001).
    if (repository === "") {
      setLocal(
        "The image has no repository. Type the full reference, repository@sha256:…, for example registry.example/app@sha256:9f2c41e8….",
      );
      return;
    }
    setLocal(undefined);
    onSubmit(digest, repository);
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} aria-label="Deploy image">
      <Field
        id="deploy-image"
        label="Image"
        hint="The image with its digest, for example registry.example/app@sha256:9f2c41e8…. Tags such as :latest are not deployed."
        error={fieldError}
      >
        <Input
          id="deploy-image"
          name="image"
          placeholder="sha256:"
          spellCheck={false}
          autoComplete="off"
          value={value}
          aria-invalid={fieldError ? true : undefined}
          onChange={(e) => {
            setValue(e.target.value);
            setLocal(undefined);
          }}
          className="font-mono"
        />
      </Field>
      {elsewhere && <ErrorNotice error={elsewhere} />}
      <div
        className={
          cancel === undefined ? undefined : "mt-2 flex items-center justify-between gap-2"
        }
      >
        {cancel}
        <RoleAction allowed={canDeploy} need="deployer">
          <Button type="submit" tone={tone} disabled={pending}>
            {pending ? "Deploying…" : "Deploy image"}
          </Button>
        </RoleAction>
      </div>
    </form>
  );
}

// The phase a failed deploy stopped in: the last forward phase the panel stored a start time for.
const failedPhase = (times: Readonly<Record<string, string>> | undefined): string =>
  [...DEPLOY_PHASES].reverse().find((p) => times?.[p.name] !== undefined)?.name ?? "pending";

// FR-013 / FR-059: the phases of the live deploy. rolling_back names the release that keeps serving and shows the
// cause the server sent. The cause is never written here.
export function DeployProgress({
  phase,
  keeping,
  cause,
  times,
}: {
  phase: string;
  times?: Readonly<Record<string, string>> | undefined;
  keeping?: number | undefined;
  cause?: UiError | undefined;
}) {
  if (isRollingBack(phase)) {
    return (
      <div className="flex flex-col gap-3">
        <Callout tone="danger">
          Rolling back.{" "}
          {keeping === undefined
            ? "The previous release keeps serving traffic."
            : `Release ${keeping} keeps serving traffic.`}
        </Callout>
        {cause && <ErrorNotice error={cause} />}
        <OperationPhases phases={DEPLOY_PHASES} current={failedPhase(times)} failed times={times} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <OperationPhases phases={DEPLOY_PHASES} current={phase} times={times} />
      {phase !== "done" && (
        <Callout tone="info">
          The current release keeps serving traffic until the new replicas pass their health checks.
          If they fail, Scalia rolls back on its own.
        </Callout>
      )}
    </div>
  );
}

// FR-059: a deploy that failed its health check. The previous release keeps serving and traffic did not change; the last log
// lines of the new release's replicas say why. `lines` is undefined while they load.
export function FailedDeploy({
  failed,
  keeping,
  lines,
  release,
}: {
  failed: number;
  keeping?: number | undefined;
  lines:
    | ReadonlyArray<{ readonly at: string; readonly replicaId: string; readonly line: string }>
    | undefined;
  // qeQzqb1auM: "Release 10 · failed · started 13:56 by Bruno Tavares", when the release carries them.
  release?: { readonly createdAt?: string | undefined; readonly author?: string | undefined };
}) {
  const started =
    release?.createdAt === undefined ? "" : ` · started ${dayTime(release.createdAt)}`;
  const by = release?.author === undefined ? "" : ` by ${release.author}`;
  return (
    <section className="flex flex-col gap-2.5" aria-label="Failed deploy">
      <Callout tone="danger">
        Release {failed} failed its health check and was rolled back.{" "}
        {keeping === undefined
          ? "Traffic did not change."
          : `Release ${keeping} keeps serving; traffic did not change.`}
      </Callout>
      <h2 className="px-1 text-small text-text-muted">
        Last log lines of release {failed}
        {started}
        {by}
      </h2>
      <div className="rounded-card border border-border bg-card px-4 py-3">
        {lines === undefined ? (
          <p className="text-small text-text-muted">Loading…</p>
        ) : lines.length === 0 ? (
          <p className="text-small text-text-muted">
            The new replicas wrote no log line before they stopped.
          </p>
        ) : (
          <pre className="max-h-64 overflow-auto font-mono text-small leading-5 text-text-2">
            {lines.map((l) => `${clockOf(l.at)}  ${l.line}`).join("\n")}
          </pre>
        )}
      </div>
    </section>
  );
}

// The log line's time as the frame prints it (13:57:31); the replica is in the logs tab.
const clockOf = (at: string) =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

// S06/S07: a service with no release names the next action (FR-015).
export function NoRelease({ canDeploy, onDeploy }: { canDeploy: boolean; onDeploy: () => void }) {
  return (
    <EmptyState
      icon={<IconPackage size={20} stroke={1.8} />}
      title="No release yet"
      hint="Publish an image by digest to run this service."
      action={
        <RoleAction allowed={canDeploy} need="deployer">
          <Button tone="primary" size="sm" onClick={onDeploy}>
            Deploy image
          </Button>
        </RoleAction>
      }
    />
  );
}

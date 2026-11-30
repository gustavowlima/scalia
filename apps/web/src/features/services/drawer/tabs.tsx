import { Link } from "@tanstack/react-router";
import { Callout, Field, Input, Segmented, SegmentedItem, SettingRow, Status } from "@/components";
import { renewalAlert } from "@/features/domains/domain-status";
import { DeployImageControl } from "@/features/services/deploy-image";
import type { Draft } from "@/features/services/drawer/draft";
import { portError, replicasError, secondsError } from "@/features/services/validate";
import { routes } from "@/lib/routes";

// The tab bodies of the service drawer (F9fFGuOcQr, p7smpDe3li, ybsa8HxBy_, OSh9WXG0xW). They edit the draft the
// drawer holds; Save in the footer sends what changed. Each one is a plain view so the rules can be tested alone.

export type DomainRow = {
  readonly host: string;
  readonly kind: string;
  readonly status: string;
  readonly certExpiresAt?: string | null | undefined;
};

export function SourceTab({ serviceId, canDeploy }: { serviceId: string; canDeploy: boolean }) {
  return (
    <div className="flex flex-col gap-4">
      <SettingRow
        title="Publish an image"
        hint="Scalia runs the image you name by digest. Publishing a new digest rolls out a new release; the one serving keeps serving until the new one is healthy."
      >
        <DeployImageControl serviceId={serviceId} canDeploy={canDeploy} tone="secondary" />
      </SettingRow>
    </div>
  );
}

export function NetworkingTab({
  draft,
  onChange,
  domains,
  projectSlug,
  envName,
  serviceName,
}: {
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
  domains: ReadonlyArray<DomainRow>;
  projectSlug: string;
  envName: string;
  serviceName: string;
}) {
  const error = portError(draft.port);
  return (
    <div className="flex flex-col gap-5">
      <SettingRow
        title="Who can reach it"
        hint="Internal services have no public address. Other services call them by name."
      >
        <Segmented
          aria-label="Who can reach it"
          value={draft.exposed ? "public" : "internal"}
          onValueChange={(v) => onChange({ exposed: v === "public" })}
        >
          <SegmentedItem value="public" aria-label="Public">
            Public
          </SegmentedItem>
          <SegmentedItem value="internal" aria-label="Internal only">
            Internal only
          </SegmentedItem>
        </Segmented>
      </SettingRow>
      <SettingRow
        title="Domains"
        hint="Addresses of this service. Scalia issues and renews the certificates."
      >
        <ul className="flex flex-col overflow-hidden rounded-card border border-border">
          {domains.map((domain) => (
            <li
              key={domain.host}
              className="flex min-h-12 items-center justify-between gap-3 border-border px-4 py-2.5 not-last:border-b"
            >
              <span className="flex flex-col">
                <span className="font-mono text-small">{domain.host}</span>
                <span className="text-[12px] text-text-muted">
                  {domain.kind === "auto" ? "Automatic · always on" : "Custom domain"}
                </span>
              </span>
              {domain.status === "pending_verification" ? (
                <Status tone="warning">Needs DNS</Status>
              ) : (
                <span className="text-small text-text-muted">{domain.status}</span>
              )}
            </li>
          ))}
        </ul>
        {domains.map((domain) => {
          const alert = renewalAlert(domain, new Date());
          return alert ? (
            <Callout key={`renewal-${domain.host}`} tone="warning">
              {alert}
            </Callout>
          ) : null;
        })}
        <Link
          {...routes.serviceDomains({ project: projectSlug, env: envName, service: serviceName })}
          className="self-start text-small text-primary-text no-underline"
        >
          Manage domains
        </Link>
      </SettingRow>
      <Field id="svc-port" label="Port" hint="The port this service listens on." error={error}>
        <Input
          id="svc-port"
          inputMode="numeric"
          value={draft.port}
          aria-invalid={error ? true : undefined}
          onChange={(e) => onChange({ port: e.target.value })}
          className="font-mono"
        />
      </Field>
    </div>
  );
}

export function ScaleTab({
  draft,
  onChange,
}: {
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
}) {
  const error = replicasError(draft.replicas);
  return (
    <div className="flex flex-col gap-5">
      <Field
        id="svc-replicas"
        label="Replicas"
        hint="Copies of this service that run at once."
        error={error}
      >
        <Input
          id="svc-replicas"
          inputMode="numeric"
          value={draft.replicas}
          aria-invalid={error ? true : undefined}
          onChange={(e) => onChange({ replicas: e.target.value })}
        />
      </Field>
    </div>
  );
}

export function DeployTab({
  draft,
  onChange,
}: {
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
}) {
  const timeoutError = secondsError(draft.timeoutSeconds);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex gap-3">
        <div className="flex-[2]">
          <Field
            id="svc-health-path"
            label="Health check"
            hint="A new version gets traffic only after it answers here."
          >
            <Input
              id="svc-health-path"
              value={draft.healthPath}
              onChange={(e) => onChange({ healthPath: e.target.value })}
              className="font-mono"
            />
          </Field>
        </div>
        <div className="flex-1">
          <Field id="svc-timeout" label="Give up after (s)" error={timeoutError}>
            <Input
              id="svc-timeout"
              inputMode="numeric"
              value={draft.timeoutSeconds}
              aria-invalid={timeoutError ? true : undefined}
              onChange={(e) => onChange({ timeoutSeconds: e.target.value })}
            />
          </Field>
        </div>
      </div>
      <SettingRow
        title="If something goes wrong"
        hint="The previous version keeps serving until the new one is healthy. Scalia rolls back on its own if it is not."
      >
        <Status tone="success">Rolls back on its own</Status>
      </SettingRow>
    </div>
  );
}

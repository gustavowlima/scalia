import type {
  Domain,
  DomainAddRequest,
  DomainRemoveRequest,
  DomainVerifyRequest,
} from "@scalia/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  Button,
  Callout,
  CodeBlock,
  Dialog,
  DialogContent,
  ErrorNotice,
  Field,
  GroupLabel,
  Input,
  ListRow,
  RoleAction,
  RowGroup,
  Status,
} from "@/components";
import { domainStatus, renewalAlert } from "@/features/domains/domain-status";
import { refusalText } from "@/lib/refusal";
import { roleAtLeast, type ServiceScope, useMyRole } from "@/lib/scope";
import type { Panel } from "@/rpc/client";
import { toUiError, type UiError } from "@/rpc/errors";
import { rpcMutation, rpcQuery } from "@/rpc/query";

export function AddDomainButton({ canWrite, onClick }: { canWrite: boolean; onClick: () => void }) {
  return (
    <RoleAction allowed={canWrite} need="admin">
      <Button tone="primary" size="sm" onClick={onClick}>
        Add domain
      </Button>
    </RoleAction>
  );
}

// S10 Domains (0lD-cnfdC6), as a section the service's Networking tab can drop in. It lists the automatic subdomain
// and the custom domains, shows the TXT record of a domain still waiting for verification, and adds or removes one.
// Writes need admin (FR-046); a disabled control names the role (FR-016).
export function DomainsSection({
  scope,
  adding: addingFromPage,
  onAdding,
}: {
  scope: ServiceScope;
  // The page (S10) puts "Add domain" in its header and holds the dialog's state; the section alone keeps its own.
  adding?: boolean;
  onAdding?: (open: boolean) => void;
}) {
  const serviceId = scope.service.id;
  const canWrite = roleAtLeast(useMyRole(scope.orgId, scope.project.id), "admin");
  const [addingHere, setAddingHere] = useState(false);
  const adding = addingFromPage ?? addingHere;
  const setAdding = onAdding ?? setAddingHere;
  const listKey = ["domain.list", serviceId];

  const list = useQuery({
    ...rpcQuery(listKey, (panel: Panel) => panel["domain.list"]({ serviceId })),
    retry: false,
  });
  const add = useMutation({
    mutationFn: rpcMutation(
      (panel: Panel, input: DomainAddRequest) => panel["domain.add"](input),
      [listKey],
    ),
  });
  const verify = useMutation({
    mutationFn: rpcMutation(
      (panel: Panel, input: DomainVerifyRequest) => panel["domain.verify"](input),
      [listKey],
    ),
  });
  const remove = useMutation({
    mutationFn: rpcMutation(
      (panel: Panel, input: DomainRemoveRequest) => panel["domain.remove"](input),
      [listKey],
    ),
  });

  const domains = list.data ?? [];
  const waiting = domains.find((d) => d.kind === "custom" && d.status === "pending_verification");
  const verifyError =
    waiting && verify.variables?.host === waiting.host && verify.error
      ? toUiError(verify.error)
      : undefined;

  return (
    <div className="flex w-full flex-col gap-2.5">
      <GroupLabel
        end={
          onAdding === undefined ? (
            <AddDomainButton canWrite={canWrite} onClick={() => setAdding(true)} />
          ) : undefined
        }
      >
        {list.data ? `Domains · ${domains.length}` : "Domains"}
      </GroupLabel>
      {list.isPending && (
        <p className="py-6 text-center text-body text-text-muted">Loading domains…</p>
      )}
      {list.isError && <ErrorNotice error={toUiError(list.error)} />}
      {domains.map((d) => {
        const alert = renewalAlert(d, new Date());
        return alert ? (
          <Callout key={`renewal-${d.host}`} tone="warning">
            {alert}
          </Callout>
        ) : null;
      })}
      {list.data && (
        <DomainList
          domains={domains}
          exposed={scope.service.exposed}
          canWrite={canWrite}
          removing={remove.isPending ? remove.variables?.host : undefined}
          onRemove={(host) =>
            remove.mutate({ serviceId, host, idempotencyKey: crypto.randomUUID() })
          }
        />
      )}
      {list.data && !domains.some((d) => d.kind === "custom") && (
        <p className="px-1 text-small text-text-muted">
          Add your own domain to serve this service on it. Scalia then issues its certificate.
        </p>
      )}
      {remove.error && <ErrorNotice error={toUiError(remove.error)} />}
      {waiting && (
        <>
          <GroupLabel>Verify {waiting.host}</GroupLabel>
          <DomainVerifyCard
            domain={waiting}
            canWrite={canWrite}
            pending={verify.isPending}
            error={verifyError}
            onVerify={() =>
              verify.mutate({ serviceId, host: waiting.host, idempotencyKey: crypto.randomUUID() })
            }
          />
        </>
      )}
      <Dialog
        open={adding}
        onOpenChange={(open) => {
          if (!open) {
            add.reset();
            setAdding(false);
          }
        }}
      >
        <DialogContent
          title="Add a domain"
          description="Point the domain at Scalia, then publish the TXT record the next screen shows."
        >
          <AddDomainForm
            pending={add.isPending}
            error={add.error ? toUiError(add.error) : undefined}
            onSubmit={(host) =>
              add.mutate(
                { serviceId, host, idempotencyKey: crypto.randomUUID() },
                { onSuccess: () => setAdding(false) },
              )
            }
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}

// The automatic subdomain comes first, always (frame 0lD-cnfdC6). The panel records it at the service's first deploy,
// when it has a base domain and the service is public; until then the row says when it will exist. `exposed` is passed
// by the section, which knows the service; without it only the listed domains are shown.
export function DomainList({
  domains,
  exposed,
  canWrite,
  removing,
  onRemove,
}: {
  domains: ReadonlyArray<typeof Domain.Type>;
  exposed?: boolean | undefined;
  canWrite: boolean;
  removing?: string | undefined;
  onRemove: (host: string) => void;
}) {
  const ordered = [...domains].sort(
    (a, b) => Number(a.kind !== "auto") - Number(b.kind !== "auto"),
  );
  const noAuto = exposed !== undefined && !domains.some((d) => d.kind === "auto");
  return (
    <RowGroup>
      {noAuto && (
        <ListRow
          title="Automatic subdomain"
          desc={
            exposed
              ? "Assigned at the first deploy, under the panel's base domain"
              : "No public address: the service is private, reached only inside its environment"
          }
          trailing={<Status tone="muted">{exposed ? "Not assigned yet" : "Private"}</Status>}
        />
      )}
      {ordered.map((d) => {
        const status = domainStatus(d.status);
        return (
          <ListRow
            key={d.id}
            title={d.host}
            desc={d.kind === "auto" ? "Automatic subdomain · always on" : "Custom domain"}
            trailing={
              <span className="flex items-center gap-3">
                <Status tone={status.tone}>{status.label}</Status>
                {d.kind === "custom" && (
                  <RoleAction allowed={canWrite} need="admin">
                    <Button
                      tone="ghost"
                      size="xs"
                      disabled={removing === d.host}
                      onClick={() => onRemove(d.host)}
                    >
                      Remove
                    </Button>
                  </RoleAction>
                )}
              </span>
            }
          />
        );
      })}
    </RowGroup>
  );
}

// The TXT record the domain needs before it can be verified, and the verify action. The record text comes from the
// panel as it is (name, type, value); the screen does not rebuild it.
export function DomainVerifyCard({
  domain,
  canWrite,
  pending,
  error,
  onVerify,
}: {
  domain: typeof Domain.Type;
  canWrite: boolean;
  pending: boolean;
  error?: UiError | undefined;
  onVerify: () => void;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-card border border-border bg-card p-4">
      <p className="text-body text-text-2">
        Create this TXT record at your DNS provider, then verify. Changes can take a few minutes to
        appear.
      </p>
      <CodeBlock>{domain.expectedTxt}</CodeBlock>
      {error && <ErrorNotice error={error} />}
      <div className="flex justify-end">
        <RoleAction allowed={canWrite} need="admin">
          <Button tone="secondary" size="sm" disabled={pending} onClick={onVerify}>
            {pending ? "Verifying…" : "Verify again"}
          </Button>
        </RoleAction>
      </div>
    </section>
  );
}

// The host to add. A ValidationError on `host`, or HostTaken, is named on the field; any other error is a notice.
export function AddDomainForm({
  pending,
  error,
  onSubmit,
}: {
  pending: boolean;
  error?: UiError | undefined;
  onSubmit: (host: string) => void;
}) {
  const [host, setHost] = useState("");
  const fieldError =
    error && (error.field === "host" || error.tag === "HostTaken") ? refusalText(error) : undefined;
  const notice = error && fieldError === undefined ? error : undefined;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(host.trim());
      }}
    >
      <Field
        id="domain-host"
        label="Domain"
        error={fieldError}
        hint="The name visitors type, such as pay.example.com."
      >
        <Input
          id="domain-host"
          value={host}
          onChange={(e) => setHost(e.target.value)}
          aria-invalid={fieldError ? true : undefined}
          placeholder="pay.example.com"
          autoComplete="off"
          spellCheck={false}
        />
      </Field>
      {notice && <ErrorNotice error={notice} />}
      <div className="flex justify-end">
        <Button type="submit" tone="primary" size="sm" disabled={pending || host.trim() === ""}>
          {pending ? "Adding…" : "Add domain"}
        </Button>
      </div>
    </form>
  );
}

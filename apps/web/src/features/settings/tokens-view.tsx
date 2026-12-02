import type { ApiTokenCreated, ApiTokenMeta } from "@scalia/contracts";
import { IconKey } from "@tabler/icons-react";
import { useState } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  EmptyState,
  ErrorNotice,
  Field,
  GroupLabel,
  Input,
  ListRow,
  OneTimeSecret,
  RowGroup,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Status,
} from "@/components";
import { SettingsShell } from "@/features/settings/settings-nav";
import { choiceOf } from "@/lib/choice";
import { MEMBER_ROLES, type MemberRole } from "@/lib/scope";
import { shortDate } from "@/lib/when";
import { toUiError, type UiError } from "@/rpc/errors";

export type TokenRow = typeof ApiTokenMeta.Type;
export type IssuedToken = typeof ApiTokenCreated.Type;
export type ProjectOption = { readonly id: string; readonly name: string };
export type TokenInput = {
  readonly name: string;
  readonly scopeType: "org" | "project";
  readonly scopeId: string;
  readonly role: MemberRole;
  readonly expiresAt: string;
  readonly idempotencyKey: string;
};

const ORG_SCOPE = "org";

export type TokensViewProps = {
  readonly tokens: ReadonlyArray<TokenRow> | undefined;
  readonly error?: UiError | undefined;
  readonly projects: ReadonlyArray<ProjectOption>;
  readonly onCreate: (input: TokenInput) => Promise<IssuedToken | undefined>;
  readonly onRevoke: (tokenId: string) => Promise<void>;
};

// S18 API tokens (GJo0-CUOoh). The token value is shown once, in the create dialog; the list never has it (FR-030).
// A token past its expiry is listed as inactive and cannot be used (FR-030, US2 #6).
export function TokensView({ tokens, error, projects, onCreate, onRevoke }: TokensViewProps) {
  const [creating, setCreating] = useState(false);
  const [failure, setFailure] = useState<UiError | undefined>(undefined);
  // GJo0-CUOoh: the new token sits in a banner on the page, not in the dialog that made it. Shown once.
  const [issued, setIssued] = useState<{ name: string; token: string } | undefined>(undefined);
  const now = Date.now();
  const active = (tokens ?? []).filter((t) => Date.parse(t.expiresAt) > now);
  const inactive = (tokens ?? []).filter((t) => Date.parse(t.expiresAt) <= now);

  const revoke = async (tokenId: string) => {
    setFailure(undefined);
    try {
      await onRevoke(tokenId);
    } catch (cause) {
      setFailure(toUiError(cause));
    }
  };

  const empty = tokens !== undefined && tokens.length === 0;
  const newToken = (
    <Button tone="primary" size="sm" onClick={() => setCreating(true)}>
      New token
    </Button>
  );
  return (
    // With no token the empty state holds the one primary action, so the header does not repeat it (as S11 and S15).
    <SettingsShell current="tokens" title="API tokens" actions={empty ? undefined : newToken}>
      <div className="flex w-full flex-col gap-2.5">
        {error && <ErrorNotice error={error} />}
        {failure && <ErrorNotice error={failure} />}
        {issued && (
          <section
            aria-label="New token"
            className="flex flex-col gap-2.5 rounded-card bg-card p-4 shadow-[inset_0_0_0_1px_var(--color-border)]"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-body font-semibold text-text">{issued.name} created</span>
              <Button tone="ghost" size="xs" onClick={() => setIssued(undefined)}>
                Done
              </Button>
            </div>
            <OneTimeSecret value={issued.token} />
          </section>
        )}
        {tokens === undefined && !error && <LoadingRows />}
        {empty && (
          <EmptyState
            icon={<IconKey size={20} stroke={1.8} />}
            title="No API tokens yet"
            hint="Create one for a script or a CI job. Its value is shown once."
            action={newToken}
          />
        )}
        {tokens !== undefined && !empty && (
          <>
            <GroupLabel>Active · {active.length}</GroupLabel>
            {active.length > 0 && (
              <RowGroup>
                {active.map((t) => (
                  <ListRow
                    key={t.id}
                    title={t.name}
                    desc={`${scopeLabel(t, projects)} · ${t.role} · expires ${shortDate(t.expiresAt)}`}
                    trailing={
                      <Button tone="ghost" size="xs" onClick={() => void revoke(t.id)}>
                        Revoke
                      </Button>
                    }
                  />
                ))}
              </RowGroup>
            )}
            {/* An empty group is left out, as in GJo0-CUOoh. */}
            {inactive.length > 0 && <GroupLabel>Inactive · {inactive.length}</GroupLabel>}
            {inactive.length > 0 && (
              <RowGroup>
                {inactive.map((t) => (
                  <ListRow
                    key={t.id}
                    title={t.name}
                    desc={`${scopeLabel(t, projects)} · ${t.role} · expired ${shortDate(t.expiresAt)}`}
                    trailing={<Status tone="muted">Expired</Status>}
                  />
                ))}
              </RowGroup>
            )}
          </>
        )}
      </div>
      {creating && (
        <CreateTokenDialog
          onClose={() => setCreating(false)}
          onIssued={(name, token) => setIssued({ name, token })}
          projects={projects}
          onCreate={onCreate}
        />
      )}
    </SettingsShell>
  );
}

// Placeholder rows while the list loads, in the shape of the rows that replace them.
function LoadingRows() {
  return (
    <div role="status" aria-label="Loading tokens…">
      <RowGroup>
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex min-h-14 flex-col justify-center gap-1.5 px-4 py-2.5">
            <span className="h-3.5 w-40 animate-pulse rounded-full bg-fill motion-reduce:animate-none" />
            <span className="h-3 w-64 animate-pulse rounded-full bg-fill-faint motion-reduce:animate-none" />
          </div>
        ))}
      </RowGroup>
    </div>
  );
}

const scopeLabel = (t: TokenRow, projects: ReadonlyArray<ProjectOption>) =>
  t.scopeType === "org"
    ? "Whole organization"
    : (projects.find((p) => p.id === t.scopeId)?.name ?? "Project");

// Name, scope, role and a required expiry (ExpiryRequired). The token is shown here once; closing drops it.
function CreateTokenDialog({
  onClose,
  onIssued,
  projects,
  onCreate,
}: {
  onClose: () => void;
  onIssued: (name: string, token: string) => void;
  projects: ReadonlyArray<ProjectOption>;
  onCreate: (input: TokenInput) => Promise<IssuedToken | undefined>;
}) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [name, setName] = useState("");
  const [scope, setScope] = useState<string>(ORG_SCOPE);
  const [role, setRole] = useState<MemberRole>("deployer");
  const [date, setDate] = useState("");
  const [errors, setErrors] = useState<{ name?: string; expiresAt?: string }>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<UiError | undefined>(undefined);

  const submit = async () => {
    const next: { name?: string; expiresAt?: string } = {};
    if (name.trim() === "") next.name = "Name the token so you can tell it apart later.";
    if (date === "") next.expiresAt = "Pick when the token expires.";
    setErrors(next);
    if (next.name || next.expiresAt) return;
    setError(undefined);
    setPending(true);
    try {
      const result = await onCreate({
        name: name.trim(),
        scopeType: scope === ORG_SCOPE ? "org" : "project",
        scopeId: scope === ORG_SCOPE ? "" : scope,
        role,
        expiresAt: new Date(`${date}T23:59:59`).toISOString(),
        idempotencyKey,
      });
      if (result) onIssued(name.trim(), result.token);
      onClose();
    } catch (cause) {
      const ui = toUiError(cause);
      if (ui.field === "expiresAt") setErrors({ expiresAt: ui.cause });
      else if (ui.field === "name") setErrors({ name: ui.cause });
      else setError(ui);
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title="New API token"
        description="Use it in a script or a CI job. It is shown once."
        actions={
          <>
            <Button tone="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button tone="primary" disabled={pending} onClick={() => void submit()}>
              Create token
            </Button>
          </>
        }
      >
        {error && <ErrorNotice error={error} />}
        <div className="flex flex-col gap-4">
          <Field id="token-name" label="Name" error={errors.name}>
            <Input id="token-name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="flex flex-col gap-1.5">
            <span className="text-small font-medium text-text-2">Scope</span>
            <Select value={scope} onValueChange={setScope}>
              <SelectTrigger aria-label="Scope">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ORG_SCOPE}>Whole organization</SelectItem>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-small font-medium text-text-2">Role</span>
            <Select
              value={role}
              onValueChange={(v) => {
                const next = choiceOf(MEMBER_ROLES, v);
                if (next !== undefined) setRole(next);
              }}
            >
              <SelectTrigger aria-label="Role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MEMBER_ROLES.map((r) => (
                  <SelectItem key={r} value={r}>
                    {r}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Field
            id="token-expiry"
            label="Expires on"
            hint="Every token has an end date. Pick the last day it works."
            error={errors.expiresAt}
          >
            <Input
              id="token-expiry"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

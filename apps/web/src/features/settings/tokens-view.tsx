import type { ApiTokenCreated, ApiTokenMeta } from "@scalia/contracts";
import { IconPlus } from "@tabler/icons-react";
import { useState } from "react";
import {
  AppShell,
  Button,
  Dialog,
  DialogContent,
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
import { SettingsNav } from "@/features/settings/settings-nav";
import { choiceOf } from "@/lib/choice";
import { MEMBER_ROLES, type MemberRole } from "@/lib/scope";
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

const dateOf = (iso: string) => new Date(iso).toLocaleDateString();

// S18 API tokens (GJo0-CUOoh). The token value is shown once, in the create dialog; the list never has it (FR-030).
// A token past its expiry is listed as inactive and cannot be used (FR-030, US2 #6).
export function TokensView({ tokens, error, projects, onCreate, onRevoke }: TokensViewProps) {
  const [creating, setCreating] = useState(false);
  const [failure, setFailure] = useState<UiError | undefined>(undefined);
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

  return (
    <AppShell
      current="settings"
      crumbs="Settings"
      title="API tokens"
      width="wide"
      actions={
        <Button tone="primary" size="sm" onClick={() => setCreating(true)}>
          <IconPlus stroke={1.8} />
          New token
        </Button>
      }
    >
      <div className="flex items-start gap-7">
        <SettingsNav current="tokens" />
        <div className="flex min-w-0 flex-1 flex-col gap-2.5">
          {error && <ErrorNotice error={error} />}
          {failure && <ErrorNotice error={failure} />}
          {tokens === undefined && !error && (
            <p className="px-1 text-body text-text-muted">Loading tokens…</p>
          )}
          {tokens !== undefined && tokens.length === 0 && (
            <Status tone="muted">No API tokens yet. Create one for a script or a CI job.</Status>
          )}
          {tokens !== undefined && (
            <>
              <GroupLabel>Active · {active.length}</GroupLabel>
              {active.length > 0 && (
                <RowGroup>
                  {active.map((t) => (
                    <ListRow
                      key={t.id}
                      title={t.name}
                      desc={`${scopeLabel(t, projects)} · ${t.role} · expires ${dateOf(t.expiresAt)}`}
                      trailing={
                        <Button tone="ghost" size="xs" onClick={() => void revoke(t.id)}>
                          Revoke
                        </Button>
                      }
                    />
                  ))}
                </RowGroup>
              )}
              <GroupLabel>Inactive · {inactive.length}</GroupLabel>
              {inactive.length > 0 && (
                <RowGroup>
                  {inactive.map((t) => (
                    <ListRow
                      key={t.id}
                      title={t.name}
                      desc={`${scopeLabel(t, projects)} · ${t.role} · expired ${dateOf(t.expiresAt)}`}
                      trailing={<Status tone="muted">Expired</Status>}
                    />
                  ))}
                </RowGroup>
              )}
            </>
          )}
        </div>
      </div>
      {creating && (
        <CreateTokenDialog
          onClose={() => setCreating(false)}
          projects={projects}
          onCreate={onCreate}
        />
      )}
    </AppShell>
  );
}

const scopeLabel = (t: TokenRow, projects: ReadonlyArray<ProjectOption>) =>
  t.scopeType === "org"
    ? "Whole organization"
    : (projects.find((p) => p.id === t.scopeId)?.name ?? "Project");

// Name, scope, role and a required expiry (ExpiryRequired). The token is shown here once; closing drops it.
function CreateTokenDialog({
  onClose,
  projects,
  onCreate,
}: {
  onClose: () => void;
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
  const [issued, setIssued] = useState<IssuedToken | undefined>(undefined);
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
      if (result) setIssued(result);
      else onClose();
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
          issued ? (
            <Button tone="primary" onClick={onClose}>
              Done
            </Button>
          ) : (
            <>
              <Button tone="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button tone="primary" disabled={pending} onClick={() => void submit()}>
                Create token
              </Button>
            </>
          )
        }
      >
        {error && <ErrorNotice error={error} />}
        {issued ? (
          <OneTimeSecret value={issued.token} />
        ) : (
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
        )}
      </DialogContent>
    </Dialog>
  );
}

import { useState } from "react";
import {
  Button,
  Callout,
  Checkbox,
  Dialog,
  DialogContent,
  ErrorNotice,
  Field,
  OneTimeSecret,
  Segmented,
  SegmentedItem,
} from "@/components";
import { choiceOf } from "@/lib/choice";
import { toUiError, type UiError } from "@/rpc/errors";

// The roles a server can join with. The panel checks them again (VM_ROLES) and answers ValidationError with the list.
export const VM_ROLES = ["worker", "edge", "control", "builder"] as const;

const HOUR = 60 * 60 * 1000;
const EXPIRY = {
  "1h": { label: "1 hour", ms: HOUR },
  "24h": { label: "24 hours", ms: 24 * HOUR },
  "7d": { label: "7 days", ms: 7 * 24 * HOUR },
} as const;
type Expiry = keyof typeof EXPIRY;
const EXPIRY_KEYS: ReadonlyArray<Expiry> = ["1h", "24h", "7d"];

export type IssuedToken = { readonly token: string; readonly expiresAt: string };
export type RegistrationInput = {
  readonly roles: ReadonlyArray<string>;
  readonly expiresAt: string;
  readonly idempotencyKey: string;
};

// FR-017: the token is shown here once. It lives in this dialog's state only; closing the dialog drops it.
// `onCreateToken` answers undefined when the panel had already applied the same request (DuplicateRequest).
export function RegisterServerDialog({
  onClose,
  onCreateToken,
}: {
  onClose: () => void;
  onCreateToken: (input: RegistrationInput) => Promise<IssuedToken | undefined>;
}) {
  // One key per dialog opening, so a retried click cannot create a second token (FR-014).
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [roles, setRoles] = useState<ReadonlyArray<string>>([]);
  const [expiry, setExpiry] = useState<Expiry>("24h");
  const [pending, setPending] = useState(false);
  const [issued, setIssued] = useState<IssuedToken | undefined>(undefined);
  const [duplicate, setDuplicate] = useState(false);
  const [error, setError] = useState<UiError | undefined>(undefined);
  const [rolesError, setRolesError] = useState<string | undefined>(undefined);

  const submit = async () => {
    if (roles.length === 0) {
      setRolesError("Pick at least one role.");
      return;
    }
    setRolesError(undefined);
    setError(undefined);
    setPending(true);
    try {
      const result = await onCreateToken({
        roles,
        expiresAt: new Date(Date.now() + EXPIRY[expiry].ms).toISOString(),
        idempotencyKey,
      });
      if (result === undefined) setDuplicate(true);
      else setIssued(result);
    } catch (cause) {
      const ui = toUiError(cause);
      if (ui.field === "roles") setRolesError(ui.cause);
      else setError(ui);
    } finally {
      setPending(false);
    }
  };

  const toggle = (role: string, on: boolean) =>
    setRoles((current) => (on ? [...current, role] : current.filter((r) => r !== role)));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title="Add a server"
        description="A server joins once, with this token. It is not shown again after you close this dialog."
        actions={
          issued || duplicate ? (
            <Button tone="primary" onClick={onClose}>
              Done
            </Button>
          ) : (
            <>
              <Button tone="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button tone="primary" disabled={pending} onClick={() => void submit()}>
                {pending ? "Creating…" : "Create token"}
              </Button>
            </>
          )
        }
      >
        {error && <ErrorNotice error={error} />}
        {duplicate && (
          <Callout tone="warning">
            This request was already applied. The token was shown when it was first created. Close
            this dialog and create a new one if you need another.
          </Callout>
        )}
        {issued ? (
          <div className="flex flex-col gap-2">
            <OneTimeSecret value={issued.token} />
            <span className="text-small text-text-muted">
              Expires {new Date(issued.expiresAt).toLocaleString()}.
            </span>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <Field
              id="roles"
              label="Roles"
              error={rolesError}
              hint="The server takes the roles you pick."
            >
              <div className="flex flex-wrap gap-4 pt-1">
                {VM_ROLES.map((role) => (
                  <div key={role} className="flex items-center gap-2 text-body text-text">
                    <Checkbox
                      id={`role-${role}`}
                      checked={roles.includes(role)}
                      onCheckedChange={(on) => toggle(role, on === true)}
                    />
                    <label htmlFor={`role-${role}`}>{role}</label>
                  </div>
                ))}
              </div>
            </Field>
            <div className="flex flex-col gap-1.5">
              <span className="text-small font-medium text-text-2">Token valid for</span>
              <Segmented
                value={expiry}
                onValueChange={(v) => {
                  const next = choiceOf(EXPIRY_KEYS, v);
                  if (next !== undefined) setExpiry(next);
                }}
                aria-label="Token valid for"
              >
                {EXPIRY_KEYS.map((key) => (
                  <SegmentedItem key={key} value={key}>
                    {EXPIRY[key].label}
                  </SegmentedItem>
                ))}
              </Segmented>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

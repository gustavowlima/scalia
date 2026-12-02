import type { Member, Person } from "@scalia/contracts";
import type * as React from "react";
import { useState } from "react";
import {
  Avatar,
  Button,
  Dialog,
  DialogContent,
  ErrorNotice,
  Field,
  GroupLabel,
  Input,
  ListRow,
  RoleAction,
  RowGroup,
  SearchField,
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
import { toUiError, type UiError } from "@/rpc/errors";

export type MemberRow = typeof Member.Type;
export type PersonRow = typeof Person.Type;

// The roles of the organization scope (RF-03). The panel validates the choice again.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type MembersViewProps = {
  readonly members: ReadonlyArray<MemberRow> | undefined;
  readonly me: string | undefined;
  readonly canManage: boolean;
  readonly onSetRole: (userId: string, role: MemberRole) => Promise<void>;
  readonly onRemove: (userId: string) => Promise<void>;
  readonly onFind: (email: string) => Promise<PersonRow>;
  readonly onAdd: (userId: string, role: MemberRole) => Promise<void>;
  // A failed read of the member list: cause and fix, never a stack trace.
  readonly error?: UiError | undefined;
  // FR-029: which members are shown, the organization's or one project's. Absent: organization only.
  readonly scopePicker?: React.ReactNode;
};

// Two letters for the avatar: the first letters of the first two words of the name, or of the email, or the id.
export const personInitials = (member: Pick<MemberRow, "name" | "email" | "userId">) => {
  const words = (member.name || member.email?.split("@")[0] || member.userId)
    .split(/[\s._-]+/)
    .filter(Boolean);
  const letters =
    words.length > 1
      ? `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}`
      : (words[0] ?? "").slice(0, 2);
  return letters.toUpperCase();
};

// The second line: the email, and "you" on the caller's own row.
const memberDesc = (member: MemberRow, me: string | undefined) => {
  const you = member.userId === me;
  if (member.email === undefined) return you ? "you" : undefined;
  return you ? `${member.email} · you` : member.email;
};

// S17 Members (zvQC87tn6u). Organization members are changed by an owner (FR-042); the last owner cannot go (LastOwner).
export function MembersView(props: MembersViewProps) {
  const { members, me, canManage, onSetRole, onRemove } = props;
  const [failure, setFailure] = useState<UiError | undefined>(undefined);
  const shownError = failure ?? props.error;
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<MemberRow | undefined>(undefined);
  // zvQC87tn6u "Find by name or email": filters the rows on screen; the count stays the scope's.
  const [find, setFind] = useState("");
  const query = find.trim().toLowerCase();
  const shown =
    query === ""
      ? members
      : members?.filter((m) =>
          [m.name, m.email, m.userId].some((v) => v?.toLowerCase().includes(query)),
        );

  const attempt = async (work: () => Promise<void>) => {
    setFailure(undefined);
    try {
      await work();
    } catch (cause) {
      setFailure(toUiError(cause));
    }
  };

  return (
    <SettingsShell
      current="members"
      title="Members"
      actions={
        <RoleAction allowed={canManage} need="owner">
          <Button tone="primary" size="sm" onClick={() => setAdding(true)}>
            Add member
          </Button>
        </RoleAction>
      }
    >
      <div className="flex w-full flex-col gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {props.scopePicker}
          <span className="flex-1" />
          <SearchField label="Find by name or email" value={find} onChange={setFind} />
        </div>
        {shownError && <ErrorNotice error={shownError} />}
        {members === undefined ? (
          <p className="px-1 text-body text-text-muted">Loading members…</p>
        ) : (
          <>
            <GroupLabel>Organization · {members.length}</GroupLabel>
            <RowGroup>
              {(shown ?? []).map((member) => (
                <ListRow
                  key={member.id}
                  lead={<Avatar initials={personInitials(member)} />}
                  title={
                    member.name ? (
                      member.name
                    ) : (
                      <span className="font-mono text-small">{member.userId}</span>
                    )
                  }
                  desc={memberDesc(member, me)}
                  trailing={
                    <div className="flex items-center gap-2">
                      <RoleAction allowed={canManage} need="owner">
                        <Select
                          value={member.role}
                          onValueChange={(v) => {
                            const role = choiceOf(MEMBER_ROLES, v);
                            if (role !== undefined)
                              void attempt(() => onSetRole(member.userId, role));
                          }}
                        >
                          <SelectTrigger
                            aria-label={`Role of ${member.name ?? member.userId}`}
                            className="w-[132px]"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {MEMBER_ROLES.map((role) => (
                              <SelectItem key={role} value={role}>
                                {role}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </RoleAction>
                      <RoleAction allowed={canManage} need="owner">
                        <Button tone="ghost" size="xs" onClick={() => setRemoving(member)}>
                          Remove
                        </Button>
                      </RoleAction>
                    </div>
                  }
                />
              ))}
            </RowGroup>
          </>
        )}
        {members !== undefined && members.length === 0 && (
          <Status tone="muted">No members yet.</Status>
        )}
      </div>

      {adding && (
        <AddMemberDialog
          onClose={() => setAdding(false)}
          onFind={props.onFind}
          onAdd={props.onAdd}
        />
      )}
      <Dialog
        open={removing !== undefined}
        onOpenChange={(open) => !open && setRemoving(undefined)}
      >
        <DialogContent
          title={`Remove ${removing?.name ?? removing?.userId ?? "member"}?`}
          description="They lose access to the organization. Their past actions stay in Activity."
          actions={
            <>
              <Button tone="ghost" onClick={() => setRemoving(undefined)}>
                Cancel
              </Button>
              <Button
                tone="danger"
                onClick={() => {
                  const target = removing;
                  setRemoving(undefined);
                  if (target) void attempt(() => onRemove(target.userId));
                }}
              >
                Remove member
              </Button>
            </>
          }
        />
      </Dialog>
    </SettingsShell>
  );
}

// Find by email, then choose the role: the person is shown before anything is changed (FR-029).
function AddMemberDialog({
  onClose,
  onFind,
  onAdd,
}: {
  onClose: () => void;
  onFind: (email: string) => Promise<PersonRow>;
  onAdd: (userId: string, role: MemberRole) => Promise<void>;
}) {
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | undefined>(undefined);
  const [person, setPerson] = useState<PersonRow | undefined>(undefined);
  const [role, setRole] = useState<MemberRole>("viewer");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<UiError | undefined>(undefined);

  const find = async () => {
    if (!EMAIL.test(email)) {
      setEmailError("Enter an email address, like name@example.com.");
      return;
    }
    setEmailError(undefined);
    setError(undefined);
    setPending(true);
    try {
      setPerson(await onFind(email.trim()));
    } catch (cause) {
      setError(toUiError(cause));
    } finally {
      setPending(false);
    }
  };

  const add = async () => {
    if (person === undefined) return;
    setPending(true);
    try {
      await onAdd(person.id, role);
      onClose();
    } catch (cause) {
      setError(toUiError(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title="Add a member"
        description="Find a person by the email they sign in with. Nothing changes until you add them."
        actions={
          person === undefined ? (
            <Button tone="primary" disabled={pending} onClick={() => void find()}>
              Find
            </Button>
          ) : (
            <Button tone="primary" disabled={pending} onClick={() => void add()}>
              Add to organization
            </Button>
          )
        }
      >
        {error && <ErrorNotice error={error} />}
        <Field id="member-email" label="Email" error={emailError}>
          <Input
            id="member-email"
            type="email"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setPerson(undefined);
            }}
          />
        </Field>
        {person !== undefined && (
          <div className="flex flex-col gap-3 rounded-field bg-fill-faint p-3">
            <span className="text-body font-semibold">{person.name}</span>
            <span className="text-small text-text-muted">{person.email}</span>
            <Select
              value={role}
              onValueChange={(v) => {
                const next = choiceOf(MEMBER_ROLES, v);
                if (next !== undefined) setRole(next);
              }}
            >
              <SelectTrigger aria-label="Role" className="w-[170px]">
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
        )}
      </DialogContent>
    </Dialog>
  );
}

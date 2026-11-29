import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  ErrorNotice,
  GroupLabel,
  ListRow,
  RowGroup,
  Status,
} from "@/components";
import { type Account, getAccount } from "@/features/account/account-api";
import {
  BackupCodesStep,
  PasswordStep,
  TotpVerifyStep,
} from "@/features/account/two-factor-dialog";
import { verifyTotp } from "@/features/auth/auth-api";
import { SettingsShell } from "@/features/settings/settings-nav";
import {
  disableTotp,
  enableTotp,
  generateBackupCodes,
  listSessions,
  type Outcome,
  type Refusal,
  revokeOtherSessions,
  revokeSession,
  type SessionRow,
  type TotpSetup,
} from "@/lib/auth-http";
import { useSession } from "@/lib/scope";
import { refusalOf, toUiError, UNEXPECTED_FAILURE } from "@/rpc/errors";

// The check-in side of a write: a failed Outcome is thrown as its Refusal so react-query carries it as the error.
const unwrap = <T,>(outcome: Outcome<T>): T => {
  if (!outcome.ok) throw outcome.refusal;
  return outcome.value;
};
// The mutations throw a Refusal (from unwrap), but react-query types the error as unknown: an error without a
// cause and fix gets the generic answer instead of a blank notice.
const refusalFor = (error: unknown): Refusal => refusalOf(error) ?? UNEXPECTED_FAILURE;

// The sessions of the person (FR-020). The current session is marked by its id; it has no "Sign out" control here.
export function SessionList({
  rows,
  currentId,
  pending,
  onRevoke,
}: {
  rows: ReadonlyArray<SessionRow>;
  currentId: string | undefined;
  pending: boolean;
  onRevoke: (sessionId: string) => void;
}) {
  return (
    <RowGroup>
      {rows.map((s) => (
        <ListRow
          key={s.id}
          title={s.userAgent ?? "Unknown browser or app"}
          desc={s.createdAt ? `Signed in ${new Date(s.createdAt).toLocaleDateString()}` : undefined}
          trailing={
            s.id !== "" && s.id === currentId ? (
              <Status tone="primary">Current</Status>
            ) : (
              <Button tone="ghost" size="xs" onClick={() => onRevoke(s.id)} disabled={pending}>
                Sign out
              </Button>
            )
          }
        />
      ))}
    </RowGroup>
  );
}

type Flow = "none" | "set-up" | "replace" | "codes";

// S03 Account and security (20G5Q_qH6H), FR-020: the person, the second factor, and their sessions.
export function SecurityScreen() {
  const queryClient = useQueryClient();
  const account = useQuery({ queryKey: ["account"], queryFn: getAccount, retry: false });
  const sessions = useQuery({
    queryKey: ["account", "sessions"],
    queryFn: async () => unwrap(await listSessions()),
    retry: false,
  });
  // The current session is the one whose id the session read returns (no token is read here).
  const currentId = useSession()?.session?.id;
  const [flow, setFlow] = useState<Flow>("none");
  const [setup, setSetup] = useState<TotpSetup | undefined>(undefined);
  const [codes, setCodes] = useState<ReadonlyArray<string> | undefined>(undefined);
  const [step, setStep] = useState<"password" | "verify">("password");

  const refreshAccount = () => queryClient.invalidateQueries({ queryKey: ["account"] });
  const start = useMutation({
    mutationFn: async (input: { password: string; replacing: boolean }) => {
      if (input.replacing) unwrap(await disableTotp(input.password));
      return unwrap(await enableTotp(input.password));
    },
    onSuccess: (value) => {
      setSetup(value);
      setStep("verify");
    },
  });
  const verify = useMutation({
    mutationFn: async (code: string) => {
      const res = await verifyTotp(code);
      if (res.kind === "refused") throw { cause: res.cause, fix: res.fix } satisfies Refusal;
    },
    onSuccess: async () => {
      setFlow("none");
      setSetup(undefined);
      await refreshAccount();
    },
  });
  const makeCodes = useMutation({
    mutationFn: async (password: string) => unwrap(await generateBackupCodes(password)),
    onSuccess: (value) => setCodes(value),
  });
  const revoke = useMutation({
    mutationFn: async (sessionId: string) => unwrap(await revokeSession(sessionId)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["account", "sessions"] }),
  });
  const revokeOthers = useMutation({
    mutationFn: async () => unwrap(await revokeOtherSessions()),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["account", "sessions"] }),
  });

  const closeAll = () => {
    setFlow("none");
    setSetup(undefined);
    setCodes(undefined);
    setStep("password");
    start.reset();
    verify.reset();
    makeCodes.reset();
  };
  const me: Account | null | undefined = account.data;
  const rows: ReadonlyArray<SessionRow> = sessions.data ?? [];

  return (
    <SettingsShell current="account" title="Account and security">
      <div className="flex w-full flex-col gap-2.5 pb-[22px]">
        {account.isError && <ErrorNotice error={toUiError(account.error)} />}
        <GroupLabel>You</GroupLabel>
        <RowGroup>
          <ListRow title="Name" trailing={<span className="text-text-2">{me?.name ?? "…"}</span>} />
          <ListRow
            title="Email"
            trailing={<span className="text-text-2">{me?.email ?? "…"}</span>}
          />
        </RowGroup>

        <GroupLabel>Second factor</GroupLabel>
        <RowGroup>
          <ListRow
            title="Authenticator app"
            desc={
              me?.twoFactorEnabled
                ? "Required for every sign-in"
                : "Not on. Turn it on to sign in to Scalia."
            }
            trailing={
              <span className="flex items-center gap-3">
                <Status tone={me?.twoFactorEnabled ? "success" : "muted"}>
                  {me?.twoFactorEnabled ? "On" : "Off"}
                </Status>
                <Button
                  tone="ghost"
                  size="xs"
                  onClick={() => setFlow(me?.twoFactorEnabled ? "replace" : "set-up")}
                  disabled={me === undefined || me === null}
                >
                  {me?.twoFactorEnabled ? "Replace" : "Set up"}
                </Button>
              </span>
            }
          />
          <ListRow
            title="Recovery codes"
            desc="Each code signs you in once, when the app is not at hand."
            trailing={
              <Button
                tone="ghost"
                size="xs"
                onClick={() => setFlow("codes")}
                disabled={!me?.twoFactorEnabled}
              >
                New codes
              </Button>
            }
          />
        </RowGroup>

        <div className="mt-2 flex items-center justify-between">
          <GroupLabel>Sessions · {rows.length}</GroupLabel>
          <Button
            tone="ghost"
            size="xs"
            onClick={() => revokeOthers.mutate(undefined)}
            disabled={revokeOthers.isPending}
          >
            Sign out others
          </Button>
        </div>
        {sessions.isError && <ErrorNotice error={toUiError(sessions.error)} />}
        {revoke.error && <ErrorNotice error={toUiError(revoke.error)} />}
        {revokeOthers.error && <ErrorNotice error={toUiError(revokeOthers.error)} />}
        <SessionList
          rows={rows}
          currentId={currentId}
          pending={revoke.isPending}
          onRevoke={(sessionId) => revoke.mutate(sessionId)}
        />
      </div>

      <Dialog open={flow === "set-up" || flow === "replace"} onOpenChange={(o) => !o && closeAll()}>
        <DialogContent
          title={
            flow === "replace" ? "Replace the authenticator app" : "Set up the authenticator app"
          }
          description="Confirm with your password. Then add the key to your app and type its code."
        >
          {step === "password" ? (
            <PasswordStep
              label="Continue"
              pending={start.isPending}
              refusal={start.error ? refusalFor(start.error) : undefined}
              onSubmit={(password) => start.mutate({ password, replacing: flow === "replace" })}
            />
          ) : (
            setup && (
              <TotpVerifyStep
                totpURI={setup.totpURI}
                backupCodes={setup.backupCodes}
                pending={verify.isPending}
                refusal={verify.error ? refusalFor(verify.error) : undefined}
                onVerify={(code) => verify.mutate(code)}
              />
            )
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={flow === "codes"} onOpenChange={(o) => !o && closeAll()}>
        <DialogContent
          title="New recovery codes"
          description="The codes you had before stop working."
        >
          {codes ? (
            <BackupCodesStep codes={codes} onDone={closeAll} />
          ) : (
            <PasswordStep
              label="Create codes"
              pending={makeCodes.isPending}
              refusal={makeCodes.error ? refusalFor(makeCodes.error) : undefined}
              onSubmit={(password) => makeCodes.mutate(password)}
            />
          )}
        </DialogContent>
      </Dialog>
    </SettingsShell>
  );
}

import { Link, useRouter } from "@tanstack/react-router";
import type * as React from "react";
import { type FormEvent, useState } from "react";
import { Button, Callout, Field, Input, Logo } from "@/components";
import { signInWithEmail, verifyRecoveryCode, verifyTotp } from "@/features/auth/auth-api";
import { logEvent } from "@/lib/log";
import { routes } from "@/lib/routes";
import { safeNext } from "@/lib/session";

// The frame of the sign-in pages: one card, centred on the frame, no app shell (fNIw4o2y8E, BBxouYU6Yn).
function AuthCard({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <main className="flex h-dvh min-h-[600px] items-center justify-center bg-frame p-4 text-text">
      <section className="flex w-full max-w-[400px] flex-col gap-6 rounded-panel border border-border bg-card p-8">
        <div className="flex items-center gap-2 text-primary">
          <Logo size={28} />
          <span className="text-title font-semibold text-text">Scalia</span>
        </div>
        <div className="flex flex-col gap-1">
          <h1 className="text-title font-semibold">{title}</h1>
          <p className="text-small text-text-muted">{hint}</p>
        </div>
        {children}
      </section>
    </main>
  );
}

export type Refused = { readonly cause: string; readonly fix: string };

// The password sign-in. The refusal sits above the form (FR-010: cause and fix, nothing else).
export function LoginForm({
  pending,
  refusal,
  onSubmit,
}: {
  pending: boolean;
  refusal?: Refused | undefined;
  onSubmit: (email: string, password: string) => void;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit(email.trim(), password);
  };
  return (
    <AuthCard
      title="Sign in to Beyond the Bytes"
      hint="Use your company account. A second factor is required."
    >
      {refusal && (
        <Callout tone="danger">
          {refusal.cause} {refusal.fix}
        </Callout>
      )}
      {/* L-1: SSO is not offered by the API yet (email and password only). The state is visible, not a working flow. */}
      <div className="flex flex-col gap-2">
        <Button
          type="button"
          tone="secondary"
          size="sm"
          disabled
          aria-describedby="sso-not-offered"
          className="h-[38px] w-full"
        >
          Continue with SSO
        </Button>
        <p id="sso-not-offered" className="text-small text-text-muted">
          SSO not offered yet. Cause: this panel signs in with email and password only. Fix: sign in
          with your email and password below.
        </p>
      </div>
      <form className="flex flex-col gap-4" onSubmit={submit} aria-label="Sign in">
        <Field id="login-email" label="Email">
          <Input
            id="login-email"
            type="email"
            name="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={refusal ? true : undefined}
          />
        </Field>
        <Field id="login-password" label="Password">
          <Input
            id="login-password"
            type="password"
            name="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={refusal ? true : undefined}
          />
        </Field>
        <Button
          type="submit"
          tone="primary"
          size="sm"
          disabled={pending}
          className="h-[38px] w-full"
        >
          {pending ? "Signing in…" : "Sign in"}
        </Button>
      </form>
      <p className="text-small text-text-muted">
        Signing in from the CLI? Run <span className="font-mono">scalia login</span> and{" "}
        <Link {...routes.device} className="text-primary-text underline">
          approve the code here
        </Link>
        .
      </p>
    </AuthCard>
  );
}

// Second factor. `recovery` swaps the code for a recovery code (the frame's "Use a recovery code" button).
export function TwoFactorForm({
  pending,
  refusal,
  recovery,
  onToggleRecovery,
  onSubmit,
}: {
  pending: boolean;
  refusal?: Refused | undefined;
  recovery: boolean;
  onToggleRecovery: () => void;
  onSubmit: (code: string) => void;
}) {
  const [code, setCode] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit(code.replace(/\s+/g, ""));
  };
  return (
    <AuthCard
      title={recovery ? "Enter a recovery code" : "Enter your authentication code"}
      hint={
        recovery
          ? "Use one of the recovery codes you saved when you set up two-factor. Each works once."
          : "Open your authenticator app and type the 6-digit code for Scalia."
      }
    >
      <form className="flex flex-col gap-4" onSubmit={submit} aria-label="Second factor">
        <Field
          id="two-factor-code"
          label={recovery ? "Recovery code" : "Code"}
          error={refusal ? `${refusal.cause} ${refusal.fix}` : undefined}
        >
          <Input
            id="two-factor-code"
            name="code"
            inputMode={recovery ? "text" : "numeric"}
            autoComplete="one-time-code"
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
            aria-invalid={refusal ? true : undefined}
          />
        </Field>
        <div className="flex items-center justify-between gap-3">
          <Button type="button" tone="ghost" size="sm" onClick={onToggleRecovery}>
            {recovery ? "Use an authenticator code" : "Use a recovery code"}
          </Button>
          <Button type="submit" tone="primary" size="sm" disabled={pending}>
            {pending ? "Verifying…" : "Verify"}
          </Button>
        </div>
      </form>
    </AuthCard>
  );
}

// Container for /login: signs in, then goes to the second factor, or straight to `next` (the session guard sends a
// person without 2FA to /account/security first, FR-002).
export function LoginScreen({ next }: { next: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<Refused | undefined>(undefined);
  const onSubmit = async (email: string, password: string) => {
    setPending(true);
    setRefusal(undefined);
    const result = await signInWithEmail(email, password);
    setPending(false);
    if (result.kind === "refused") {
      logEvent("login.refused");
      setRefusal(result);
      return;
    }
    logEvent("login.passed", { twoFactor: result.kind === "two-factor" });
    const target =
      result.kind === "two-factor"
        ? `/login/2fa?next=${encodeURIComponent(safeNext(next))}`
        : safeNext(next);
    router.history.push(target);
  };
  return (
    <LoginForm
      pending={pending}
      refusal={refusal}
      onSubmit={(email, password) => void onSubmit(email, password)}
    />
  );
}

// Container for /login/2fa.
export function TwoFactorScreen({ next }: { next: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [recovery, setRecovery] = useState(false);
  const [refusal, setRefusal] = useState<Refused | undefined>(undefined);
  const onSubmit = async (code: string) => {
    setPending(true);
    setRefusal(undefined);
    const result = recovery ? await verifyRecoveryCode(code) : await verifyTotp(code);
    setPending(false);
    if (result.kind === "refused") {
      logEvent("login.code_refused", { recovery });
      setRefusal(result);
      return;
    }
    router.history.push(safeNext(next));
  };
  return (
    <TwoFactorForm
      pending={pending}
      refusal={refusal}
      recovery={recovery}
      onToggleRecovery={() => {
        setRecovery((r) => !r);
        setRefusal(undefined);
      }}
      onSubmit={(c) => void onSubmit(c)}
    />
  );
}

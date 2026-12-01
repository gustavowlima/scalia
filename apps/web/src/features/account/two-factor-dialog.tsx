import { useState } from "react";
import { Button, Callout, Field, Input } from "@/components";
import { secretOf } from "@/features/account/account-api";
import type { Refusal } from "@/lib/auth-http";
import { refusalText } from "@/lib/refusal";

// The steps of the second-factor set-up. Each step is a form the screen drives; nothing here is stored (FR-003).

export function PasswordStep({
  label,
  pending,
  refusal,
  onSubmit,
}: {
  label: string;
  pending: boolean;
  refusal?: Refusal | undefined;
  onSubmit: (password: string) => void;
}) {
  const [password, setPassword] = useState("");
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const typed = password;
        setPassword("");
        onSubmit(typed);
      }}
    >
      <Field id="account-password" label="Your password">
        <Input
          id="account-password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
        />
      </Field>
      {refusal && <Callout tone="danger">{refusalText(refusal)}</Callout>}
      <div className="flex justify-end">
        <Button type="submit" tone="primary" size="sm" disabled={pending || password === ""}>
          {pending ? "Working…" : label}
        </Button>
      </div>
    </form>
  );
}

// The authenticator's secret and the backup codes, shown once. The code proves the app works before 2FA turns on.
export function TotpVerifyStep({
  totpURI,
  backupCodes,
  pending,
  refusal,
  onVerify,
}: {
  totpURI: string;
  backupCodes: ReadonlyArray<string>;
  pending: boolean;
  refusal?: Refusal | undefined;
  onVerify: (code: string) => void;
}) {
  const [code, setCode] = useState("");
  const secret = secretOf(totpURI);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onVerify(code.trim());
      }}
    >
      <p className="text-body text-text-2">
        Add this key to your authenticator app, then type the code it shows.
      </p>
      <div className="rounded-field bg-code px-4 py-3 font-mono text-small break-all text-text">
        {secret ?? "The key could not be read. Start the set-up again."}
      </div>
      <p className="text-small text-text-muted">
        Save these backup codes now. They are shown only once.
      </p>
      <ul className="grid grid-cols-2 gap-1 rounded-field bg-code px-4 py-3 font-mono text-small text-text">
        {backupCodes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <Field id="account-totp" label="Code from your app">
        <Input
          id="account-totp"
          inputMode="numeric"
          autoComplete="one-time-code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
      </Field>
      {refusal && <Callout tone="danger">{refusalText(refusal)}</Callout>}
      <div className="flex justify-end">
        <Button type="submit" tone="primary" size="sm" disabled={pending || code.trim() === ""}>
          {pending ? "Checking…" : "Turn on"}
        </Button>
      </div>
    </form>
  );
}

export function BackupCodesStep({
  codes,
  onDone,
}: {
  codes: ReadonlyArray<string>;
  onDone: () => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-body text-text-2">
        Keep these codes somewhere safe. Each one signs you in once. They are shown only once.
      </p>
      <ul className="grid grid-cols-2 gap-1 rounded-field bg-code px-4 py-3 font-mono text-small text-text">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex justify-end">
        <Button tone="primary" size="sm" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

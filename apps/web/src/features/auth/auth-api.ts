// The sign-in screens' calls (S01, S02-2FA). The HTTP and its refusals live in lib/auth-http; this module says what each
// answer means on the sign-in screens. The server sets the session cookie; no token is read or stored here.
import { type Refusal, signIn, verifyBackupCode, verifyTotpCode } from "@/lib/auth-http";

export type SignInResult =
  | { readonly kind: "signed-in" }
  | { readonly kind: "two-factor" }
  | ({ readonly kind: "refused" } & Refusal);

export type CodeResult = { readonly kind: "ok" } | ({ readonly kind: "refused" } & Refusal);

export const signInWithEmail = async (email: string, password: string): Promise<SignInResult> => {
  const reply = await signIn(email, password);
  if (!reply.ok) return { kind: "refused", ...reply.refusal };
  return reply.value.twoFactor ? { kind: "two-factor" } : { kind: "signed-in" };
};

// A wrong or expired TOTP code: the server cannot tell the two apart, so the refusal says both.
export const verifyTotp = async (code: string): Promise<CodeResult> => {
  const reply = await verifyTotpCode(code);
  return reply.ok ? { kind: "ok" } : { kind: "refused", ...reply.refusal };
};

export const verifyRecoveryCode = async (code: string): Promise<CodeResult> => {
  const reply = await verifyBackupCode(code);
  return reply.ok ? { kind: "ok" } : { kind: "refused", ...reply.refusal };
};

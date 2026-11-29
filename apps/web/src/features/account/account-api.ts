// The signed-in person's account (FR-020): name, email and second-factor state, read from the session. The endpoints
// live in lib/auth-http; this module only shapes what the security screen shows.
import { getSession } from "@/lib/session";

export type Account = {
  readonly name: string;
  readonly email: string;
  readonly twoFactorEnabled: boolean;
};

// The signed-in person's name, email and second-factor state, from the session. Null when signed out or unreadable.
export const getAccount = async (): Promise<Account | null> => {
  const session = await getSession();
  if (session === null) return null;
  return {
    name: typeof session.user.name === "string" ? session.user.name : "",
    email: typeof session.user.email === "string" ? session.user.email : "",
    twoFactorEnabled: session.user.twoFactorEnabled === true,
  };
};

// The secret an authenticator app takes from the setup URI (otpauth://totp/...?secret=...). Shown once, to type in.
export const secretOf = (totpURI: string): string | undefined => {
  try {
    return new URL(totpURI).searchParams.get("secret") ?? undefined;
  } catch {
    return undefined;
  }
};

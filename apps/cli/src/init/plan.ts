// Ordered plan for `scalia init` (T021). The plan is data: it holds names, counts and steps, never
// key bytes. A runner executes each step; the KEK exists only inside the runner and is never
// written to the plan. Shares are printed one per holder, once, and are not stored by the system.

import { ADMIN_EMAIL } from "@scalia/contracts";
import { InitError, MAX_SHARES, MIN_THRESHOLD } from "@/init/shamir";

export type PlanErrorCode =
  | "EMPTY_FIELD"
  | "INVALID_ADMIN_EMAIL"
  | "THRESHOLD_TOO_LOW"
  | "HOLDERS_BELOW_THRESHOLD"
  | "HOLDERS_OUT_OF_RANGE"
  | "DUPLICATE_HOLDER";

export type InitStep =
  | {
      readonly kind: "create-agent-ca";
      readonly rootCommonName: string;
      readonly rootDir: string;
      readonly certPath: string;
      readonly keyPath: string;
    }
  | { readonly kind: "generate-kek" }
  | { readonly kind: "split-kek"; readonly threshold: number; readonly shares: number }
  | { readonly kind: "create-first-admin"; readonly organization: string; readonly email: string }
  | { readonly kind: "write-kek-file"; readonly path: string }
  | { readonly kind: "print-share"; readonly holder: string };

export type InitPlan = {
  readonly threshold: number;
  readonly shares: number;
  readonly steps: readonly InitStep[];
};

export type PlanInput = {
  readonly organization: string;
  readonly adminEmail: string;
  readonly rootCaCommonName: string;
  readonly shareHolders: readonly string[];
  readonly threshold: number;
  readonly kekFile: string;
  // The operator's offline directory (removable media) for the root CA key and certificate.
  readonly rootCaDir: string;
  // Where the panel reads the intermediate agent CA (SCALIA_AGENT_CA_CERT, SCALIA_AGENT_CA_KEY).
  readonly agentCaCert: string;
  readonly agentCaKey: string;
};

// A function declaration, so TypeScript narrows the types after each call that refuses.
function refuse(code: PlanErrorCode, cause: string, fix: string): never {
  throw new InitError<PlanErrorCode>(code, cause, fix);
}

const requireText = (field: string, value: string): void => {
  if (value.trim() === "") {
    refuse("EMPTY_FIELD", `${field} is empty`, `fill in ${field} before running scalia init`);
  }
};

const assertHolders = (holders: readonly string[], threshold: number): void => {
  for (const holder of holders) requireText("a share holder name", holder);
  if (holders.length < threshold) {
    refuse(
      "HOLDERS_BELOW_THRESHOLD",
      `${holders.length} share holders for a threshold of ${threshold}`,
      `name at least ${threshold} holders, or lower the threshold`,
    );
  }
  if (holders.length > MAX_SHARES) {
    refuse(
      "HOLDERS_OUT_OF_RANGE",
      `${holders.length} share holders, the maximum is ${MAX_SHARES}`,
      `split the custody among at most ${MAX_SHARES} holders`,
    );
  }
  const normalized = new Set(holders.map((holder) => holder.trim().toLowerCase()));
  if (normalized.size !== holders.length) {
    refuse(
      "DUPLICATE_HOLDER",
      "two share holders have the same name (case and spaces ignored)",
      "name each holder once: one holder, one share",
    );
  }
};

export const planInit = (input: PlanInput): InitPlan => {
  const { organization, adminEmail, rootCaCommonName, shareHolders, threshold, kekFile } = input;
  requireText("the organization", organization);
  requireText("the root CA common name", rootCaCommonName);
  requireText("the KEK file path", kekFile);
  requireText("the root CA directory", input.rootCaDir);
  requireText("the agent CA certificate path", input.agentCaCert);
  requireText("the agent CA key path", input.agentCaKey);
  if (!ADMIN_EMAIL.test(adminEmail)) {
    throw new InitError<PlanErrorCode>(
      "INVALID_ADMIN_EMAIL",
      `admin email "${adminEmail}" is not a valid address`,
      "pass the first administrator's email, for example ana@example.com",
    );
  }
  if (!Number.isInteger(threshold) || threshold < MIN_THRESHOLD) {
    refuse(
      "THRESHOLD_TOO_LOW",
      `threshold is ${threshold}, below ${MIN_THRESHOLD}`,
      `use a threshold of at least ${MIN_THRESHOLD}, so that one holder cannot rebuild the KEK alone`,
    );
  }
  assertHolders(shareHolders, threshold);

  const shares = shareHolders.length;
  const steps: InitStep[] = [
    // The CA comes first: it uses nothing else, and a later failure before the admin exists removes its files (run.ts).
    {
      kind: "create-agent-ca",
      rootCommonName: rootCaCommonName,
      rootDir: input.rootCaDir,
      certPath: input.agentCaCert,
      keyPath: input.agentCaKey,
    },
    { kind: "generate-kek" },
    { kind: "split-kek", threshold, shares },
    // The KEK file comes before the admin: the admin is the first use of the KEK, so the key is on disk before any row
    // is encrypted with it. When the admin step fails, the runner removes the file again (run.ts).
    { kind: "write-kek-file", path: kekFile },
    { kind: "create-first-admin", organization, email: adminEmail },
    ...shareHolders.map((holder): InitStep => ({ kind: "print-share", holder })),
  ];
  return { threshold, shares, steps };
};

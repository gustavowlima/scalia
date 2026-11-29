// Redaction of log lines before they leave the host (FR-042, ADR-034: the agent redacts its own output). Exact secret values are
// replaced first, longest first, so a secret that contains a shorter one is hidden whole. Token
// shapes are replaced after, to catch credentials the agent does not know by value.

import { Context, Effect, Layer, Ref } from "effect";

export const REDACTED = "[REDACTED]";
export const REDACTED_PRIVATE_KEY = "[REDACTED PRIVATE KEY]";

// Secrets shorter than this are not used as exact matches: a 3-character value would mangle
// unrelated log text. They are counted instead, so the caller can tell the operator.
export const MIN_EXACT_SECRET_LENGTH = 6;

export type RedactResult = {
  readonly text: string;
  // Number of entries in exactSecrets that were too short to match exactly.
  readonly shortSecretsSkipped: number;
};

const AWS_ACCESS_KEY_ID = /AKIA[0-9A-Z]{16}/g;
const BEARER_TOKEN = /Bearer\s+[A-Za-z0-9\-._~+/]+=*/g;
// A BEGIN marker without an END on the same line swallows the rest of the line, which is the
// marker form a line-based pipeline can produce for a multi-line key.
const PRIVATE_KEY_BLOCK =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;

const replaceExact = (text: string, secret: string): string => text.split(secret).join(REDACTED);

const replaceTokenShapes = (text: string): string =>
  text
    .replace(PRIVATE_KEY_BLOCK, REDACTED_PRIVATE_KEY)
    .replace(BEARER_TOKEN, `Bearer ${REDACTED}`)
    .replace(AWS_ACCESS_KEY_ID, REDACTED);

export const redact = (line: string, exactSecrets: readonly string[]): RedactResult => {
  const shortSecretsSkipped = exactSecrets.filter((s) => s.length < MIN_EXACT_SECRET_LENGTH).length;
  // Deduplicated and sorted by length, longest first, so overlapping values are fully hidden.
  const secrets = [...new Set(exactSecrets)]
    .filter((s) => s.length >= MIN_EXACT_SECRET_LENGTH)
    .sort((a, b) => b.length - a.length);
  let text = secrets.reduce(replaceExact, line);
  text = replaceTokenShapes(text);
  return { text, shortSecretsSkipped };
};

// The exact values this agent has been given (secrets, the WireGuard key). Every line the agent returns to the panel or
// writes to its log goes through text(), so a value learned at delivery is hidden from then on. The values live only
// in this Ref, in memory: they are never written anywhere by the redactor.
export class Redactor extends Context.Service<Redactor>()("agent/Redactor", {
  make: Effect.gen(function* () {
    const known = yield* Ref.make<ReadonlyArray<string>>([]);
    // The names (never the values) of secrets too short to hide by exact match. Their values reach log lines unredacted,
    // so replica.logs refuses while any is known (exec/queries.ts).
    const unredactable = yield* Ref.make<ReadonlyArray<string>>([]);
    return {
      remember: (values: ReadonlyArray<string>): Effect.Effect<void> =>
        Ref.update(known, (current) => [...current, ...values]),
      text: (line: string): Effect.Effect<string> =>
        Effect.map(Ref.get(known), (values) => redact(line, values).text),
      rememberUnredactable: (names: ReadonlyArray<string>): Effect.Effect<void> =>
        Ref.update(unredactable, (current) => [...current, ...names]),
      unredactable: Ref.get(unredactable),
    };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}

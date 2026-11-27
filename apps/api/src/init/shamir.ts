// Shamir secret sharing for the KEK (ADR-019: backup split among administrators, no single holder can rebuild it).
//
// Library: shamir-secret-sharing@0.0.4 (privy-io, Apache-2.0, zero dependencies).
// Why this one: it is the only maintained TypeScript GF(2^8) implementation on npm whose README
// reports independent audits (Cure53 and Zellic), and it uses the Web Crypto CSPRNG.
// Rejected: secrets.js-grempe (last release 2022, no audit reported) and shamir@0.7.1 (last
// release 2022). Hand-rolled GF(256) was rejected as a security risk.
//
// The library does not store the threshold and does not check the result. This module adds a
// 2-byte header per share: [format version, threshold]. The share index is the last byte the
// library writes. Reconstruction does not verify the KEK, so the caller must check it (for
// example by unwrapping a known DEK) before using it.

import { combine, split } from "shamir-secret-sharing";

export const KEK_BYTES = 32;
export const MIN_THRESHOLD = 2;
export const MAX_SHARES = 255;

const SHARE_VERSION = 1;
const HEADER_BYTES = 2;

export type ShamirErrorCode =
  | "THRESHOLD_TOO_LOW"
  | "SHARES_OUT_OF_RANGE"
  | "KEK_LENGTH"
  | "SHARE_INVALID"
  | "THRESHOLD_MISMATCH"
  | "DUPLICATE_INDEX"
  | "TOO_FEW_SHARES";

// Typed refusal with the cause and the fix. Shared with plan.ts, which passes its own code union.
export class InitError<Code extends string> extends Error {
  override readonly cause: string;
  readonly fix: string;
  readonly code: Code;

  constructor(code: Code, cause: string, fix: string) {
    super(`${cause}. Fix: ${fix}`);
    this.name = "InitError";
    this.code = code;
    this.cause = cause;
    this.fix = fix;
  }
}

export type ShamirError = InitError<ShamirErrorCode>;

export type SplitOptions = { readonly threshold: number; readonly shares: number };

// A function declaration, so TypeScript narrows the types after each call that refuses.
function refuse(code: ShamirErrorCode, cause: string, fix: string): never {
  throw new InitError(code, cause, fix);
}

const assertKek = (kek: Uint8Array): void => {
  if (kek.length !== KEK_BYTES) {
    refuse(
      "KEK_LENGTH",
      `the KEK has ${kek.length} bytes, expected ${KEK_BYTES}`,
      "generate a 32-byte KEK with crypto.getRandomValues(new Uint8Array(32))",
    );
  }
};

const assertSplitParams = ({ threshold, shares }: SplitOptions): void => {
  if (!Number.isInteger(threshold) || threshold < MIN_THRESHOLD) {
    refuse(
      "THRESHOLD_TOO_LOW",
      `threshold is ${threshold}, below ${MIN_THRESHOLD}`,
      `use a threshold of at least ${MIN_THRESHOLD}, so that one holder cannot rebuild the KEK alone`,
    );
  }
  if (!Number.isInteger(shares) || shares < threshold || shares > MAX_SHARES) {
    refuse(
      "SHARES_OUT_OF_RANGE",
      `shares is ${shares}, outside ${threshold}..${MAX_SHARES}`,
      `create at least the threshold (${threshold}) and at most ${MAX_SHARES} shares`,
    );
  }
};

const withHeader = (threshold: number, share: Uint8Array): Uint8Array => {
  const framed = new Uint8Array(HEADER_BYTES + share.length);
  framed[0] = SHARE_VERSION;
  framed[1] = threshold;
  framed.set(share, HEADER_BYTES);
  return framed;
};

type ParsedShare = {
  readonly threshold: number;
  readonly index: number;
  readonly body: Uint8Array;
};

const parseShare = (share: Uint8Array): ParsedShare => {
  const version = share[0];
  const threshold = share[1];
  const index = share.at(-1);
  if (
    share.length < HEADER_BYTES + 2 ||
    version !== SHARE_VERSION ||
    threshold === undefined ||
    threshold < MIN_THRESHOLD ||
    index === undefined ||
    index === 0
  ) {
    refuse(
      "SHARE_INVALID",
      "a share is truncated, has an unknown version, or records a threshold below 2",
      "pass only complete, unmodified shares produced by splitKek",
    );
  }
  return { threshold, index, body: share.subarray(HEADER_BYTES) };
};

export const splitKek = async (kek: Uint8Array, options: SplitOptions): Promise<Uint8Array[]> => {
  assertKek(kek);
  assertSplitParams(options);
  const raw = await split(kek, options.shares, options.threshold);
  return raw.map((share) => withHeader(options.threshold, share));
};

export const combineKek = async (shares: readonly Uint8Array[]): Promise<Uint8Array> => {
  const parsed = shares.map(parseShare);
  const first = parsed[0];
  if (first === undefined) {
    refuse(
      "TOO_FEW_SHARES",
      "no shares were given",
      "provide at least the threshold number of distinct shares",
    );
  }
  if (parsed.some((p) => p.threshold !== first.threshold || p.body.length !== first.body.length)) {
    refuse(
      "THRESHOLD_MISMATCH",
      "the shares come from different splits (their thresholds or lengths differ)",
      "combine only shares produced by one splitKek call",
    );
  }
  if (new Set(parsed.map((p) => p.index)).size !== parsed.length) {
    refuse(
      "DUPLICATE_INDEX",
      "two shares have the same index, so they are the same share",
      "give each holder's share once",
    );
  }
  if (parsed.length < first.threshold) {
    refuse(
      "TOO_FEW_SHARES",
      `${parsed.length} shares given, the threshold is ${first.threshold}`,
      `collect at least ${first.threshold} distinct shares from the holders`,
    );
  }
  return combine(parsed.map((p) => p.body));
};

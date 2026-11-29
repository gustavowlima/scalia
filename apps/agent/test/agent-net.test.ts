import { expect, test } from "bun:test";
import {
  buildRegistrationRequest,
  MAX_TOKEN_CHARS,
  parseRegistrationResponse,
} from "@/net/registration";
import { renewalDecision } from "@/net/renewal";
import type { SyncState } from "@/net/sync";
import { ack, applyDesired, disconnect, newSyncState, recordEvent, resumeFrom } from "@/net/sync";
import type { Result } from "@/reconcile/types";

// Returns the value of an ok result and fails the test with the refusal's cause otherwise.
const unwrap = <T, E extends { readonly cause: string }>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(result.error.cause);
  return result.value;
};

const kindOf = <T, E extends { readonly kind: string }>(result: Result<T, E>): string =>
  result.ok ? "ok" : result.error.kind;

const TOKEN = "secret-token-XYZ123";
const PUBLIC_KEY =
  "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAabc123==\n-----END PUBLIC KEY-----\n";
const CERTIFICATE =
  "-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIUabc123==\n-----END CERTIFICATE-----\n";
const DIGEST = `sha256:${"a".repeat(64)}`;
// Well-formed key shapes: 65-byte P-256 point and 32-byte WireGuard key, base64.
const DELIVERY_KEY = `${"A".repeat(87)}=`;
const WIREGUARD_KEY = `${"B".repeat(43)}=`;

const requestInput = {
  registrationToken: TOKEN,
  csrPublicKeyPem: PUBLIC_KEY,
  hardware: { kvm: true, vtpm: false, cpus: 4, memoryMb: 8192, diskMb: 51200 },
  osDigest: DIGEST,
  deliveryPublicKey: DELIVERY_KEY,
  wireguardPublicKey: WIREGUARD_KEY,
};

test("registration refuses an empty token and a missing osDigest", () => {
  expect(kindOf(buildRegistrationRequest({ ...requestInput, registrationToken: "" }))).toBe(
    "empty-token",
  );
  expect(kindOf(buildRegistrationRequest({ ...requestInput, osDigest: undefined }))).toBe(
    "missing-os-digest",
  );
  expect(kindOf(buildRegistrationRequest({ ...requestInput, osDigest: "  " }))).toBe(
    "missing-os-digest",
  );
});

test("registration refuses a token longer than 256 characters and accepts exactly 256", () => {
  const longToken = `${TOKEN}${"x".repeat(MAX_TOKEN_CHARS)}`;
  const refused = buildRegistrationRequest({ ...requestInput, registrationToken: longToken });
  expect(kindOf(refused)).toBe("token-too-long");
  expect(
    kindOf(
      buildRegistrationRequest({
        ...requestInput,
        registrationToken: "t".repeat(MAX_TOKEN_CHARS),
      }),
    ),
  ).toBe("ok");
});

test("the token appears only in the request body, never in a refusal", () => {
  const request = unwrap(buildRegistrationRequest(requestInput));
  const body = JSON.stringify(request);
  expect(body.split(TOKEN).length - 1).toBe(1);
  expect(request.token).toBe(TOKEN);

  const refused = buildRegistrationRequest({
    ...requestInput,
    registrationToken: `${TOKEN}${"x".repeat(MAX_TOKEN_CHARS)}`,
    osDigest: undefined,
  });
  expect(JSON.stringify(refused)).not.toContain(TOKEN);
});

test("a registration response with a missing certificate is refused", () => {
  const withoutCertificate = { vmId: "vm-1", panelVersion: "0.1.0" };
  expect(kindOf(parseRegistrationResponse(withoutCertificate))).toBe("missing-certificate");
  expect(kindOf(parseRegistrationResponse({ ...withoutCertificate, certificatePem: "" }))).toBe(
    "missing-certificate",
  );
  expect(kindOf(parseRegistrationResponse(null))).toBe("invalid-response");
  expect(
    kindOf(
      parseRegistrationResponse({
        certificatePem: "not a pem",
        vmId: "vm-1",
        panelVersion: "0.1.0",
      }),
    ),
  ).toBe("invalid-response");
});

test("a valid registration response is parsed into its three fields", () => {
  const parsed = unwrap(
    parseRegistrationResponse({ certificatePem: CERTIFICATE, vmId: "vm-1", panelVersion: "0.1.0" }),
  );
  expect(parsed).toEqual({ certificatePem: CERTIFICATE, vmId: "vm-1", panelVersion: "0.1.0" });
});

const T0 = new Date("2026-11-27T00:00:00Z");
const hours = (h: number) => new Date(T0.getTime() + h * 3_600_000);

test("renewal waits at 10 h, renews at 13 h and reports expired at 25 h for a 24 h certificate", () => {
  const window = { notBefore: T0, notAfter: hours(24) };
  expect(unwrap(renewalDecision({ ...window, now: hours(10) }))).toBe("wait");
  expect(unwrap(renewalDecision({ ...window, now: hours(12) }))).toBe("renew");
  expect(unwrap(renewalDecision({ ...window, now: hours(13) }))).toBe("renew");
  expect(unwrap(renewalDecision({ ...window, now: hours(24) }))).toBe("expired");
  expect(unwrap(renewalDecision({ ...window, now: hours(25) }))).toBe("expired");
});

test("renewal refuses a certificate with a 48 h lifetime and an inverted window", () => {
  expect(kindOf(renewalDecision({ notBefore: T0, notAfter: hours(48), now: hours(1) }))).toBe(
    "lifetime-too-long",
  );
  expect(kindOf(renewalDecision({ notBefore: hours(5), notAfter: T0, now: hours(1) }))).toBe(
    "invalid-window",
  );
});

test("recordEvent refuses a duplicate and a gap", () => {
  const first = unwrap(recordEvent(newSyncState, 1));
  expect(kindOf(recordEvent(first, 1))).toBe("duplicate-event");

  const acked = unwrap(ack(first, 1));
  expect(kindOf(recordEvent(acked, 1))).toBe("duplicate-event");
  expect(kindOf(recordEvent(acked, 3))).toBe("event-gap");
  expect(kindOf(recordEvent(newSyncState, 0))).toBe("invalid-event-number");
});

test("ack never moves the acknowledged number backward", () => {
  let state: SyncState = newSyncState;
  for (const n of [1, 2, 3]) state = unwrap(ack(unwrap(recordEvent(state, n)), n));
  expect(state.lastAcked).toBe(3);

  const backward = ack(state, 1);
  expect(kindOf(backward)).toBe("ack-backward");
  expect(state.lastAcked).toBe(3);
  expect(unwrap(ack(state, 3))).toEqual(state);
});

test("resumeFrom after a drop returns the next unacknowledged number", () => {
  let state = unwrap(ack(unwrap(recordEvent(newSyncState, 1)), 1));
  state = unwrap(recordEvent(state, 2));
  // The socket drops after event 2 was recorded but before it was acknowledged.
  state = disconnect(state);
  expect(resumeFrom(state)).toBe(2);
  expect(unwrap(recordEvent(state, 2)).pending).toBe(2);
});

test("applyDesired skips the same version and refuses an older one", () => {
  const v2 = { version: 2, replicas: [{ id: "api-1", image: "registry/app@sha256:abc" }] };
  const applied = unwrap(applyDesired(newSyncState, v2));
  expect(applied.outcome).toBe("applied");
  expect(applied.state.desired).toEqual(v2);

  const again = unwrap(applyDesired(applied.state, v2));
  expect(again.outcome).toBe("skipped");
  expect(again.state).toBe(applied.state);

  expect(kindOf(applyDesired(applied.state, { version: 1, replicas: [] }))).toBe("stale-desired");
});

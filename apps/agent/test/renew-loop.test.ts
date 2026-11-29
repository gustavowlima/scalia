import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect } from "effect";
import { certificateWindow, renewalRound } from "@/net/renew-loop";
import { fakeLink } from "./support/fake-link";

// T028: the identity certificate lives 24 h; the round renews it once half its life has passed and rewrites identity.json.
let dir = "";
let certPem = "";
const keys = {
  deliveryPublicKey: `${"A".repeat(87)}=`,
  identityPublicPem: "-----BEGIN PUBLIC KEY-----\nIDENTITY\n-----END PUBLIC KEY-----\n",
  wireguardPublicKey: `${"B".repeat(43)}=`,
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "scalia-renew-"));
  // A self-signed 24 h certificate, the lifetime the panel issues (openssl with an argv array, no shell).
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=vm-1",
      "-keyout",
      join(dir, "vm.key"),
      "-out",
      join(dir, "vm.crt"),
    ],
    { stdio: "ignore" },
  );
  certPem = readFileSync(join(dir, "vm.crt"), "utf8");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const writeIdentity = (pem: string) => {
  const path = join(dir, "identity.json");
  writeFileSync(path, JSON.stringify({ vmId: "vm-1", certificatePem: pem, panelVersion: "1.0.0" }));
  return path;
};

const round = (
  path: string,
  now: Date,
  renew: (
    csr: string,
  ) =>
    | Effect.Effect<never, string>
    | Effect.Effect<{ certificatePem: string; notBefore: string; notAfter: string }>,
) => {
  const link = fakeLink({ keys });
  const asked: string[] = [];
  return Effect.runPromise(
    renewalRound({
      identityPath: path,
      link: link.link,
      renew: (csr) => {
        asked.push(csr);
        return renew(csr);
      },
      now,
    }).pipe(Effect.provide(BunServices.layer)),
  ).then((outcome) => ({ outcome, asked }));
};

test("the certificate window is read from the PEM", () => {
  const window = certificateWindow(certPem);
  expect(window).toBeDefined();
  expect(
    (window?.notAfter.getTime() ?? 0) - (window?.notBefore.getTime() ?? 0),
  ).toBeLessThanOrEqual(24 * 3_600_000);
  expect(certificateWindow("not a certificate")).toBeUndefined();
});

test("before half its life the certificate is kept and the panel is not asked", async () => {
  const window = certificateWindow(certPem);
  const path = writeIdentity(certPem);
  const { outcome, asked } = await round(
    path,
    new Date((window?.notBefore.getTime() ?? 0) + 3_600_000),
    () => Effect.die("not expected"),
  );
  expect(outcome.kind).toBe("kept");
  expect(asked).toEqual([]);
});

test("after half its life the panel is asked with the identity key, and identity.json holds the new certificate", async () => {
  const window = certificateWindow(certPem);
  const notBefore = window?.notBefore.getTime() ?? 0;
  const now = new Date(notBefore + 13 * 3_600_000);
  const path = writeIdentity(certPem);
  const renewed = "-----BEGIN CERTIFICATE-----\nUkVORVdFRA==\n-----END CERTIFICATE-----\n";
  const { outcome, asked } = await round(path, now, () =>
    Effect.succeed({
      certificatePem: renewed,
      notBefore: now.toISOString(),
      notAfter: new Date(now.getTime() + 24 * 3_600_000).toISOString(),
    }),
  );
  expect(outcome.kind).toBe("renewed");
  expect(asked).toEqual([keys.identityPublicPem]);
  const stored = JSON.parse(readFileSync(path, "utf8"));
  expect(stored).toEqual({ vmId: "vm-1", certificatePem: renewed, panelVersion: "1.0.0" });
});

test("a panel that refuses leaves identity.json as it was and says why", async () => {
  const window = certificateWindow(certPem);
  const path = writeIdentity(certPem);
  const { outcome } = await round(
    path,
    new Date((window?.notBefore.getTime() ?? 0) + 13 * 3_600_000),
    () => Effect.fail("the certificate of VM vm-1 was revoked"),
  );
  expect(outcome.kind).toBe("failed");
  if (outcome.kind === "failed") expect(outcome.cause).toContain("revoked");
  expect(JSON.parse(readFileSync(path, "utf8")).certificatePem).toBe(certPem);
});

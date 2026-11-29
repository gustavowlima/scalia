// The panel link's identity (ADR-022): the link does not start without the VM's certificate, and it says why and how to
// fix it. The key comes from agent-exec over the link; agent-net only wraps it as PEM for the TLS handshake.
import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect } from "effect";
import { loadLinkTls, pkcs8Pem } from "@/net/identity";
import { fakeLink } from "./support/fake-link";
import { makePki } from "./support/pki";

const withDir = async <A>(use: (dir: string) => Promise<A>): Promise<A> => {
  const dir = await mkdtemp(join(tmpdir(), "scalia-identity-"));
  try {
    return await use(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const run = <A, E>(program: Effect.Effect<A, E, BunServices.BunServices>) =>
  Effect.runPromise(program.pipe(Effect.provide(BunServices.layer)));

test("without a certificate file the link is refused, with the cause and the fix", async () => {
  await withDir(async (dir) => {
    const path = join(dir, "identity.json");
    const refusal = await run(Effect.flip(loadLinkTls(path, fakeLink({ identityKey: "x" }).link)));
    expect(refusal.kind).toBe("no-certificate");
    expect(refusal.cause).toContain("has no certificate yet");
    expect(refusal.fix).toContain("SCALIA_REGISTRATION_TOKEN");
  });
});

test("a certificate file that is not an identity file is refused, and the key is never asked for", async () => {
  await withDir(async (dir) => {
    const path = join(dir, "identity.json");
    await writeFile(path, '{"vmId":"vm-1"}');
    const fake = fakeLink({ identityKey: "x" });
    const refusal = await run(Effect.flip(loadLinkTls(path, fake.link)));
    expect(refusal.kind).toBe("invalid-certificate");
    expect(refusal.fix).toContain("register the VM again");
    expect(fake.calls).toEqual([]);
  });
});

test("a key agent-exec cannot open refuses the link with agent-exec's cause and fix", async () => {
  await withDir(async (dir) => {
    const pki = await makePki(dir);
    const path = join(dir, "identity.json");
    await writeFile(
      path,
      JSON.stringify({ vmId: "vm-test", certificatePem: pki.vmCertPem, panelVersion: "0.0.0" }),
    );
    const fake = fakeLink({
      refuse: {
        "identity.key": {
          cause: "no sealed identity-key on this VM",
          fix: "register the VM first",
        },
      },
    });
    const refusal = await run(Effect.flip(loadLinkTls(path, fake.link)));
    expect(refusal).toEqual({
      kind: "no-key",
      cause: "no sealed identity-key on this VM",
      fix: "register the VM first",
    });
  });
});

test("a certificate and its key load as PEM for the TLS handshake", async () => {
  await withDir(async (dir) => {
    const pki = await makePki(dir);
    const path = join(dir, "identity.json");
    await writeFile(
      path,
      JSON.stringify({ vmId: "vm-test", certificatePem: pki.vmCertPem, panelVersion: "0.0.0" }),
    );
    const tls = await run(loadLinkTls(path, fakeLink({ identityKey: pki.vmKeyPkcs8Base64 }).link));
    expect(tls.cert).toBe(pki.vmCertPem);
    expect(tls.key.startsWith("-----BEGIN PRIVATE KEY-----\n")).toBe(true);
    expect(tls.key.trimEnd().endsWith("-----END PRIVATE KEY-----")).toBe(true);
    expect(tls.ca).toBeUndefined();
  });
});

test("the PKCS#8 body is wrapped at 64 characters per line", () => {
  const body = "A".repeat(150);
  const lines = pkcs8Pem(body).split("\n");
  expect(lines[1]).toHaveLength(64);
  expect(lines[2]).toHaveLength(64);
  expect(lines[3]).toHaveLength(22);
});

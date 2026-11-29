import { expect, test } from "bun:test";
import { ExecRequest } from "@scalia/contracts";
import { Effect, FileSystem, Layer, Schema } from "effect";
import { IDENTITY_KEY_NAME } from "@/exec/keys";
import {
  CERTS_DIR,
  PANEL_CA_FILE,
  REGISTRY_RUN_DIR,
  writeRegistryCredentials,
} from "@/exec/registry";
import { fakeVault } from "./support/fake-seal";

// spec registry-pull: Podman presents the VM's identity certificate to the Zot proxy. The key comes from the vault and is
// written to RAM only (/run/scalia/registry), with certs.d linking to it.
const CERT = "-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----\n";
const HOST = "zot.example.com:5443";

const recordingFs = () => {
  const files = new Map<string, { text: string; mode: number | undefined }>();
  const links = new Map<string, string>();
  const layer = FileSystem.layerNoop({
    readFileString: (path) =>
      path === PANEL_CA_FILE ? Effect.succeed("CA PEM") : Effect.die(`unexpected read ${path}`),
    makeDirectory: () => Effect.void,
    remove: () => Effect.void,
    writeFileString: (path, text, options) =>
      Effect.sync(() => {
        files.set(path, { text, mode: options?.mode });
      }),
    symlink: (from, to) =>
      Effect.sync(() => {
        links.set(to, from);
      }),
  });
  return { layer, files, links };
};

test("the identity key, the certificate and the CA go to RAM, and certs.d links to them", async () => {
  const fs = recordingFs();
  const vault = fakeVault({
    [IDENTITY_KEY_NAME]: JSON.stringify({ pkcs8: "S0VZ", spki: "", raw: "" }),
  });
  await Effect.runPromise(
    writeRegistryCredentials({ op: "registry.credentials", host: HOST, certificatePem: CERT }).pipe(
      Effect.provide(Layer.mergeAll(fs.layer, vault.layer)),
    ),
  );
  const run = `${REGISTRY_RUN_DIR}/${HOST}`;
  expect(fs.files.get(`${run}/client.key`)?.mode).toBe(0o600);
  expect(fs.files.get(`${run}/client.key`)?.text).toContain("-----BEGIN PRIVATE KEY-----\nS0VZ\n");
  expect(fs.files.get(`${run}/client.cert`)?.text).toBe(CERT);
  expect(fs.files.get(`${run}/ca.crt`)?.text).toBe("CA PEM");
  for (const name of ["client.key", "client.cert", "ca.crt"])
    expect(fs.links.get(`${CERTS_DIR}/${HOST}/${name}`)).toBe(`${run}/${name}`);
  // Nothing of the key is written outside the RAM directory.
  expect([...fs.files.keys()].every((path) => path.startsWith(`${REGISTRY_RUN_DIR}/`))).toBe(true);
});

test("a host that is not hostname[:port] and a certificate that is not one PEM certificate do not decode", () => {
  const decode = Schema.decodeUnknownOption(ExecRequest);
  const ok = { op: "registry.credentials", host: HOST, certificatePem: CERT };
  expect(decode(ok)._tag).toBe("Some");
  for (const host of ["../etc", "Zot.example.com", "zot example", "zot.example.com:5443/x"])
    expect(decode({ ...ok, host })._tag).toBe("None");
  expect(
    decode({
      ...ok,
      certificatePem: "-----BEGIN PRIVATE KEY-----\nQUJD\n-----END PRIVATE KEY-----\n",
    })._tag,
  ).toBe("None");
});

import { expect, test } from "bun:test";
import * as x509 from "@peculiar/x509";
import { Effect } from "effect";
import { makeAgentCa } from "@/cli/agent-ca";
import { importAgentPublicKey, issueAgentCert, loadIntermediateCa } from "@/pki/ca";

test("scalia init's CA step makes a root and an intermediate the panel loads and signs agent certificates with", async () => {
  const pems = await Effect.runPromise(
    makeAgentCa({ rootCommonName: "Acme Root CA", intermediateCommonName: "Scalia agent CA" }),
  );
  const root = new x509.X509Certificate(pems.rootCertificatePem);
  const intermediate = await loadIntermediateCa(
    pems.intermediateCertificatePem,
    pems.intermediateKeyPem,
  );
  expect(root.subject).toBe("CN=Acme Root CA");
  expect(intermediate.cert.issuer).toBe(root.subject);
  expect(await intermediate.cert.verify({ publicKey: root.publicKey })).toBe(true);
  expect(pems.rootKeyPem).toContain("-----BEGIN PRIVATE KEY-----");

  const agent = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const spki = x509.PemConverter.encode(
    await crypto.subtle.exportKey("spki", agent.publicKey),
    "PUBLIC KEY",
  );
  const cert = await issueAgentCert(intermediate, await importAgentPublicKey(spki), "vm-1");
  expect(await cert.verify({ publicKey: intermediate.cert.publicKey })).toBe(true);
});

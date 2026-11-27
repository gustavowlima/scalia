import { expect, test } from "bun:test";
import * as x509 from "@peculiar/x509";
import { AGENT_CERT_HOURS, createIntermediateCa, createRootCa, issueAgentCert } from "@/pki/ca";

test("agent certificate lasts 24 hours and is signed by the intermediate", async () => {
  const root = await createRootCa("Scalia Root");
  const intermediate = await createIntermediateCa(root, "Scalia Agents");
  const agent = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const leaf = await issueAgentCert(intermediate, agent.publicKey, "vm-7");

  const lifetimeHours = (leaf.notAfter.getTime() - leaf.notBefore.getTime()) / 3600000;
  expect(lifetimeHours).toBe(AGENT_CERT_HOURS);
  expect(leaf.subject).toBe("CN=vm-vm-7");
  expect(leaf.issuer).toBe(intermediate.cert.subject);
  expect(await leaf.verify({ publicKey: intermediate.cert.publicKey, signatureOnly: true })).toBe(
    true,
  );
  expect(await leaf.verify({ publicKey: root.cert.publicKey, signatureOnly: true })).toBe(false);
});

test("the intermediate is a CA and the agent certificate is not", async () => {
  const root = await createRootCa("Scalia Root");
  const intermediate = await createIntermediateCa(root, "Scalia Agents");
  const agent = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const leaf = await issueAgentCert(intermediate, agent.publicKey, "vm-7");
  const caExt = intermediate.cert.getExtension(x509.BasicConstraintsExtension);
  const leafExt = leaf.getExtension(x509.BasicConstraintsExtension);
  expect(caExt?.ca).toBe(true);
  expect(leafExt?.ca).toBe(false);
});

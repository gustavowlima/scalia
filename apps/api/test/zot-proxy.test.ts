import { expect, test } from "bun:test";
import { createIntermediateCa, createRootCa, issueAgentCert } from "@/pki/ca";

// T026: the Zot proxy maps a client certificate's subject to a Zot user. The agent pattern must match the subject the panel's
// CA issues to a VM, or every agent pull is refused with 403 (the pattern said CN=agent-*, the CA issues CN=vm-<id>).
const CADDYFILE = `${import.meta.dir}/../../../images/bootc/control/config/zot/zot-proxy.Caddyfile`;

test("the agent pattern of the Zot proxy matches the subject the panel issues to a VM, and nothing broader", async () => {
  const text = await Bun.file(CADDYFILE).text();
  const line = text.split("\n").find((l) => l.includes("ZOT_AUTH_AGENT") && l.includes("~^CN="));
  const pattern = line?.trim().match(/^~(\S+)\s/)?.[1];
  expect(pattern).toBeDefined();
  const agentPattern = new RegExp(pattern ?? "$^");

  const root = await createRootCa("test root");
  const intermediate = await createIntermediateCa(root, "test intermediate");
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const vmId = "0b4c2c1e-5f1a-4c3e-9d2b-7a6e5f4d3c2b";
  const cert = await issueAgentCert(intermediate, keys.publicKey, vmId);

  expect(agentPattern.test(cert.subject)).toBe(true);
  expect(agentPattern.test("CN=ci-push")).toBe(false);
  expect(agentPattern.test("CN=panel")).toBe(false);
});

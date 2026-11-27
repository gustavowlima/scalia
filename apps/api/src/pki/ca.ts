import "reflect-metadata";
import * as x509 from "@peculiar/x509";

// Certificate authority for agents (ADR-022). Root is created once and kept offline;
// the intermediate signs agent certificates. Agent certificates last 24 hours (RNF-03).
export const AGENT_CERT_HOURS = 24;
const CLIENT_AUTH = "1.3.6.1.5.5.7.3.2";

export type CaKeys = { readonly publicKey: CryptoKey; readonly privateKey: CryptoKey };

const newKeys = (extractable: boolean): Promise<CaKeys> =>
  crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, extractable, [
    "sign",
    "verify",
  ]) as Promise<CaKeys>;

export const createRootCa = async (
  commonName: string,
  years = 10,
): Promise<{ cert: x509.X509Certificate; keys: CaKeys }> => {
  const keys = await newKeys(false);
  const notBefore = new Date();
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: "01",
    name: `CN=${commonName}`,
    notBefore,
    notAfter: new Date(notBefore.getTime() + years * 365 * 24 * 3600 * 1000),
    keys,
    extensions: [
      new x509.BasicConstraintsExtension(true, undefined, true),
      new x509.KeyUsagesExtension(
        x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
        true,
      ),
    ],
  });
  return { cert, keys };
};

export const createIntermediateCa = async (
  root: { cert: x509.X509Certificate; keys: CaKeys },
  commonName: string,
  years = 5,
): Promise<{ cert: x509.X509Certificate; keys: CaKeys }> => {
  const keys = await newKeys(false);
  const notBefore = new Date();
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: "02",
    subject: `CN=${commonName}`,
    issuer: root.cert.subject,
    notBefore,
    notAfter: new Date(notBefore.getTime() + years * 365 * 24 * 3600 * 1000),
    publicKey: keys.publicKey,
    signingKey: root.keys.privateKey,
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(
        x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
        true,
      ),
    ],
  });
  return { cert, keys };
};

// The agent's private key never leaves the VM: the panel only receives a public key (CSR).
export const issueAgentCert = (
  intermediate: { cert: x509.X509Certificate; keys: CaKeys },
  agentPublicKey: CryptoKey,
  vmId: string,
  now: Date = new Date(),
): Promise<x509.X509Certificate> =>
  x509.X509CertificateGenerator.create({
    serialNumber: crypto
      .getRandomValues(new Uint8Array(16))
      .reduce((hex, b) => hex + b.toString(16).padStart(2, "0"), ""),
    subject: `CN=vm-${vmId}`,
    issuer: intermediate.cert.subject,
    notBefore: now,
    notAfter: new Date(now.getTime() + AGENT_CERT_HOURS * 3600 * 1000),
    publicKey: agentPublicKey,
    signingKey: intermediate.keys.privateKey,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([CLIENT_AUTH], false),
    ],
  });

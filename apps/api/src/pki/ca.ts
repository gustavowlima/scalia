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

// extractable is true only for `scalia init` (apps/api/src/cli/agent-ca.ts), which hands the keys to the operator once.
export const createRootCa = async (
  commonName: string,
  years = 10,
  extractable = false,
): Promise<{ cert: x509.X509Certificate; keys: CaKeys }> => {
  const keys = await newKeys(extractable);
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
  extractable = false,
): Promise<{ cert: x509.X509Certificate; keys: CaKeys }> => {
  const keys = await newKeys(extractable);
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

// Loads an intermediate CA the panel already holds: its PEM certificate and its PKCS#8 PEM private key (both from the
// environment or a secret file, never from the repo). The public key is read from the certificate, so the caller
// passes no second copy of it.
export const loadIntermediateCa = async (
  certificatePem: string,
  privateKeyPem: string,
): Promise<{ cert: x509.X509Certificate; keys: CaKeys }> => {
  const cert = new x509.X509Certificate(certificatePem);
  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    pemBody(privateKeyPem, "PRIVATE KEY"),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const publicKey = await cert.publicKey.export({ name: "ECDSA", namedCurve: "P-256" }, ["verify"]);
  return { cert, keys: { publicKey, privateKey } };
};

// The PKCS#8 PEM of an extractable private key: the format loadIntermediateCa reads.
export const privateKeyPem = async (key: CryptoKey): Promise<string> =>
  x509.PemConverter.encode(await crypto.subtle.exportKey("pkcs8", key), "PRIVATE KEY");

// Imports the public key of an agent's CSR (SubjectPublicKeyInfo PEM). Only P-256 is accepted: the agent's keys are P-256.
export const importAgentPublicKey = (spkiPem: string): Promise<CryptoKey> =>
  crypto.subtle.importKey(
    "spki",
    pemBody(spkiPem, "PUBLIC KEY"),
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["verify"],
  );

// The DER bytes between the PEM armour lines. The label is checked, so a key of another kind is refused here.
const pemBody = (pem: string, label: string): ArrayBuffer => {
  const lines = pem.trim().split(/\r?\n/);
  if (lines[0] !== `-----BEGIN ${label}-----` || lines.at(-1) !== `-----END ${label}-----`)
    throw new Error(`expected a PEM block labelled ${label}`);
  const bytes = Buffer.from(lines.slice(1, -1).join(""), "base64");
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};

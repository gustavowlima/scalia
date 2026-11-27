import { ValidationError } from "@scalia/contracts";
import type { KeyBytes, Sealed } from "@/crypto/envelope";
import { open, seal } from "@/crypto/envelope";
import { versionAad } from "@/secrets/versions";

// Delivery to a VM (T055). Each delivery uses a fresh ephemeral P-256 key; the AES key is derived
// with HKDF-SHA256 from the ECDH secret, and each value is sealed with the envelope (AES-GCM).
// The value, name and version travel inside the sealed payload, so none of them can be altered
// without failing authentication.
const CURVE = { name: "ECDH", namedCurve: "P-256" } as const;
const HKDF_INFO = new TextEncoder().encode("scalia.secret-delivery.v1");
const UTF8 = new TextDecoder("utf-8", { fatal: true });

export type DeliveryBundle = {
  readonly v: 1;
  readonly ephemeralPublicKey: string; // base64, raw P-256 point (65 bytes)
  readonly items: ReadonlyArray<Sealed>;
};

export type DeliverableSecret = {
  readonly name: string;
  readonly version: number;
  readonly binding: string;
  readonly sealed: Sealed;
};

export type DeliveredSecret = {
  readonly name: string;
  readonly version: number;
  readonly value: string;
};

// Values shorter than 6 characters are not redacted by exact match: they would also hit ordinary
// log text, so the agent must not treat them as redacted.
export const REDACTION_MIN_LENGTH = 6;

const importVmPublicKey = async (vmPublicKey: string): Promise<CryptoKey> => {
  try {
    return await crypto.subtle.importKey(
      "raw",
      Uint8Array.fromBase64(vmPublicKey),
      CURVE,
      false,
      [],
    );
  } catch (error) {
    throw new ValidationError({
      field: "vmPublicKey",
      cause: `not a P-256 public key (${String(error)})`,
      fix: "Send the VM's raw P-256 public key, base64-encoded (65 bytes, starting with 0x04)",
    });
  }
};

// HKDF salt is the ephemeral public key, so each delivery derives a different AES key.
const deriveDeliveryKey = async (
  privateKey: CryptoKey,
  publicKey: CryptoKey,
  ephemeralPublic: Uint8Array<ArrayBuffer>,
): Promise<KeyBytes> => {
  const shared = await crypto.subtle.deriveBits(
    { name: "ECDH", public: publicKey },
    privateKey,
    256,
  );
  const hkdfKey = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: ephemeralPublic, info: HKDF_INFO },
    hkdfKey,
    256,
  );
  return new Uint8Array(bits);
};

export const deliverToVm = async (
  vmPublicKey: string,
  secretVersions: ReadonlyArray<DeliverableSecret>,
  dek: KeyBytes,
): Promise<DeliveryBundle> => {
  const vmKey = await importVmPublicKey(vmPublicKey);
  const ephemeral = await crypto.subtle.generateKey(CURVE, false, ["deriveBits"]);
  const ephemeralPublic = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));
  const aesKey = await deriveDeliveryKey(ephemeral.privateKey, vmKey, ephemeralPublic);

  const items: Sealed[] = [];
  for (const secret of secretVersions) {
    const value = UTF8.decode(
      await open(dek, secret.sealed, versionAad(secret.binding, secret.version)),
    );
    const payload: DeliveredSecret = { name: secret.name, version: secret.version, value };
    items.push(await seal(aesKey, new TextEncoder().encode(JSON.stringify(payload))));
  }
  return { v: 1, ephemeralPublicKey: ephemeralPublic.toBase64(), items };
};

// Runs on the VM. A wrong private key or any altered byte makes AES-GCM authentication fail.
export const openDelivery = async (
  vmPrivateKey: CryptoKey,
  bundle: DeliveryBundle,
): Promise<ReadonlyArray<DeliveredSecret>> => {
  let aesKey: KeyBytes;
  let ephemeralPublic: Uint8Array<ArrayBuffer>;
  try {
    ephemeralPublic = Uint8Array.fromBase64(bundle.ephemeralPublicKey);
    const ephemeralKey = await crypto.subtle.importKey("raw", ephemeralPublic, CURVE, false, []);
    aesKey = await deriveDeliveryKey(vmPrivateKey, ephemeralKey, ephemeralPublic);
  } catch (error) {
    throw new ValidationError({
      field: "bundle",
      cause: `the ephemeral public key is invalid (${String(error)})`,
      fix: "Request the delivery again from the control plane",
    });
  }

  const delivered: DeliveredSecret[] = [];
  for (const item of bundle.items) {
    let payload: Uint8Array<ArrayBuffer>;
    try {
      payload = await open(aesKey, item);
    } catch (error) {
      throw new ValidationError({
        field: "bundle",
        cause: `a bundle item failed authentication: wrong VM key or altered bundle (${String(error)})`,
        fix: "Check that this VM's key matches the one registered for it, then request the delivery again",
      });
    }
    // The payload is authenticated: only the control plane could have sealed it.
    const parsed: DeliveredSecret = JSON.parse(UTF8.decode(payload));
    delivered.push(parsed);
  }
  return delivered;
};

// Exact values this VM received, for log redaction. Only values of at least REDACTION_MIN_LENGTH
// characters are returned. Longest first, so a longer value is replaced before any substring of it.
export const redactionValues = (delivered: ReadonlyArray<DeliveredSecret>): ReadonlyArray<string> =>
  [...new Set(delivered.map((item) => item.value))]
    .filter((value) => value.length >= REDACTION_MIN_LENGTH)
    .sort((a, b) => b.length - a.length);

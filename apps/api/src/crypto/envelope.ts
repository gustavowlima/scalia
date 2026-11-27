// AES-256-GCM envelope encryption (ADR-019). The KEK is supplied by the caller: how it is
// sealed (TPM via systemd-creds, or LUKS fallback) is infrastructure, not this module.
const ALG = "AES-GCM";
const NONCE_BYTES = 12;

const importKey = (raw: Uint8Array<ArrayBuffer>, usages: ReadonlyArray<"encrypt" | "decrypt">) =>
  crypto.subtle.importKey("raw", raw, ALG, false, [...usages]);

export type KeyBytes = Uint8Array<ArrayBuffer>;

export const generateKey = (): KeyBytes =>
  crypto.getRandomValues(new Uint8Array(new ArrayBuffer(32)));

export type Sealed = { readonly ciphertext: string; readonly nonce: string };

const toB64 = (bytes: Uint8Array): string => bytes.toBase64();
const fromB64 = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.fromBase64(text);

export const seal = async (
  key: KeyBytes,
  plaintext: Uint8Array<ArrayBuffer>,
  aad?: string,
): Promise<Sealed> => {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const additionalData = aad === undefined ? undefined : new TextEncoder().encode(aad);
  const encrypted = await crypto.subtle.encrypt(
    { name: ALG, iv: nonce, additionalData },
    await importKey(key, ["encrypt"]),
    plaintext,
  );
  return { ciphertext: toB64(new Uint8Array(encrypted)), nonce: toB64(nonce) };
};

// Throws if the key is wrong or the ciphertext was altered (GCM authentication tag).
export const open = async (
  key: KeyBytes,
  sealed: Sealed,
  aad?: string,
): Promise<Uint8Array<ArrayBuffer>> => {
  const additionalData = aad === undefined ? undefined : new TextEncoder().encode(aad);
  const plain = await crypto.subtle.decrypt(
    { name: ALG, iv: fromB64(sealed.nonce), additionalData },
    await importKey(key, ["decrypt"]),
    fromB64(sealed.ciphertext),
  );
  return new Uint8Array(plain) as Uint8Array<ArrayBuffer>;
};

// A DEK is wrapped by the KEK; values are sealed by the DEK (ADR-019).
export const wrapDek = (kek: KeyBytes, dek: KeyBytes): Promise<Sealed> => seal(kek, dek);
export const unwrapDek = (kek: KeyBytes, wrapped: Sealed): Promise<KeyBytes> => open(kek, wrapped);

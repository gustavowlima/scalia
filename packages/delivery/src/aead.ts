// AES-256-GCM sealing in the envelope format of the API (ADR-019): base64 nonce and ciphertext,
// optional AAD bound as UTF-8. Kept in the delivery package so the protocol needs no API code.
const ALG = "AES-GCM";
const NONCE_BYTES = 12;

export type KeyBytes = Uint8Array<ArrayBuffer>;

export type Sealed = { readonly ciphertext: string; readonly nonce: string };

const importKey = (raw: KeyBytes, usages: ReadonlyArray<"encrypt" | "decrypt">) =>
  crypto.subtle.importKey("raw", raw, ALG, false, [...usages]);

const encodeAad = (aad: string | undefined): Uint8Array<ArrayBuffer> | undefined =>
  aad === undefined ? undefined : new TextEncoder().encode(aad);

export const seal = async (
  key: KeyBytes,
  plaintext: Uint8Array<ArrayBuffer>,
  aad?: string,
): Promise<Sealed> => {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const encrypted = await crypto.subtle.encrypt(
    { name: ALG, iv: nonce, additionalData: encodeAad(aad) },
    await importKey(key, ["encrypt"]),
    plaintext,
  );
  return { ciphertext: new Uint8Array(encrypted).toBase64(), nonce: nonce.toBase64() };
};

// Throws if the key is wrong, the AAD differs or the ciphertext was altered (GCM tag).
export const open = async (
  key: KeyBytes,
  sealed: Sealed,
  aad?: string,
): Promise<Uint8Array<ArrayBuffer>> => {
  const plain = await crypto.subtle.decrypt(
    {
      name: ALG,
      iv: Uint8Array.fromBase64(sealed.nonce),
      additionalData: encodeAad(aad),
    },
    await importKey(key, ["decrypt"]),
    Uint8Array.fromBase64(sealed.ciphertext),
  );
  return new Uint8Array(plain) as Uint8Array<ArrayBuffer>;
};

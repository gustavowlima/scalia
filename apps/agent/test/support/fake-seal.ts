import { Effect, Layer } from "effect";
import { SealVault, type Vault } from "@/exec/seal";

// An in-memory vault: the sealed copies are a Map, so a test can seed one and read back what was sealed. No TPM, no disk.
export const fakeVault = (initial: Readonly<Record<string, string>> = {}) => {
  const values = new Map<string, string>(Object.entries(initial));
  const vault: Vault = {
    exists: (name) => Effect.sync(() => values.has(name)),
    seal: (name, plaintext) =>
      Effect.sync(() => {
        values.set(name, plaintext);
      }),
    open: (name) => {
      const found = values.get(name);
      return found === undefined
        ? Effect.fail({
            kind: "open-failed" as const,
            cause: `no sealed copy named ${name}`,
            fix: "provision it first",
          })
        : Effect.succeed(found);
    },
  };
  return { layer: Layer.succeed(SealVault, vault), values };
};

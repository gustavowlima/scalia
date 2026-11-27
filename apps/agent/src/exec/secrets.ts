import type { DeliveredSecret, DeliveryBundle } from "@scalia/delivery";
import { openDelivery } from "@scalia/delivery";
import { MIN_EXACT_SECRET_LENGTH } from "@/exec/redact";

// Opens a delivery on the VM with the VM's private key (same protocol as the API side, in
// @scalia/delivery). The values exist only in the returned array: never write them to a file or
// a log. A wrong key or any altered byte is refused with a ValidationError (cause and fix set).
export const openForVm = (
  vmPrivateKey: CryptoKey,
  bundle: DeliveryBundle,
): Promise<ReadonlyArray<DeliveredSecret>> => openDelivery(vmPrivateKey, bundle);

// Exact values to redact from log lines. Same rule as redact(): values shorter than
// MIN_EXACT_SECRET_LENGTH are not matched. redact() removes duplicates and sorts longest first.
export const redactionListFor = (secrets: ReadonlyArray<DeliveredSecret>): ReadonlyArray<string> =>
  secrets.map((secret) => secret.value).filter((value) => value.length >= MIN_EXACT_SECRET_LENGTH);

// Agent contact (T047, FR-033): the panel's record of the last time a VM reached it. vms/presence.ts reads that record:
// no contact for more than 60 s means "not answering". The agent link is the heartbeat. While a sync stream is open the
// VM is recorded at once and then every CONTACT_EVERY; a boot report records it too. When the link drops the ticks stop,
// so the record goes stale by itself.
import { Duration, Effect, Stream } from "effect";
import type { Store } from "@/rpc/store";

// ponytail: the record is read, changed and written back through store.vms.put (the same write boot-report makes). A state
// change in the same instant can be overwritten by it. One UPDATE of last_seen_at closes that; it needs a store method.
export const CONTACT_EVERY = Duration.seconds(15);

export const recordContact = (store: Store, vmId: string, now: Date) =>
  Effect.promise(async () => {
    const vm = await store.vms.get(vmId);
    if (vm !== undefined) await store.vms.put({ ...vm, lastSeenAt: now.toISOString() });
  });

// Contact now, then every CONTACT_EVERY for as long as the stream runs. Drain it and merge it beside the events.
export const contactWhileOpen = (store: Store, vmId: string) =>
  Stream.concat(
    Stream.fromEffect(recordContact(store, vmId, new Date())),
    Stream.tick(CONTACT_EVERY).pipe(Stream.mapEffect(() => recordContact(store, vmId, new Date()))),
  );

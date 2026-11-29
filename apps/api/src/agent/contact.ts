// Agent contact (T047, FR-033): the panel's record of the last time a VM reached it. vms/presence.ts reads that record:
// no contact for more than 60 s means "not answering". The agent link is the heartbeat. While a sync stream is open the
// VM is recorded at once and then every CONTACT_EVERY; a boot report records it too. When the link drops the ticks stop,
// so the record goes stale by itself.
import { Duration, Effect, Stream } from "effect";
import type { Store } from "@/rpc/store";

export const CONTACT_EVERY = Duration.seconds(15);

// lastSeenAt only: a read-change-write put carried a stale state over a boot report's (bug contact-overwrites-ready).
export const recordContact = (store: Store, vmId: string, now: Date) =>
  Effect.promise(() => store.vms.touch(vmId, now.toISOString()));

// Contact now, then every CONTACT_EVERY for as long as the stream runs. Drain it and merge it beside the events.
export const contactWhileOpen = (store: Store, vmId: string) =>
  Stream.concat(
    Stream.fromEffect(recordContact(store, vmId, new Date())),
    Stream.tick(CONTACT_EVERY).pipe(Stream.mapEffect(() => recordContact(store, vmId, new Date()))),
  );

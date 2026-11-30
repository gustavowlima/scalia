import type { Release } from "@scalia/contracts";
import { Effect } from "effect";
import type { ReleaseRecord, Store } from "@/rpc/store";

// A UUIDv7 (newId) carries its creation time in its first 48 bits, so a release id says when the release was made. An
// id of another shape (tests, imported rows) gives no time.
const UUID_V7 = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const createdAtOf = (id: string): string | undefined => {
  const match = UUID_V7.exec(id);
  if (match === null) return undefined;
  return new Date(Number.parseInt(`${match[1]}${match[2]}`, 16)).toISOString();
};

// release.list's answer (specs/web-closing FR-005): the stored release plus its time, its repository and its author's
// name. Each author is read once, together; a person who no longer exists leaves the author out.
export const releaseViews = Effect.fnUntraced(function* (
  store: Store,
  releases: ReadonlyArray<ReleaseRecord>,
) {
  const authorIds = [
    ...new Set(releases.flatMap((r) => (r.createdBy === undefined ? [] : [r.createdBy]))),
  ];
  const people = yield* Effect.forEach(
    authorIds,
    (id) => Effect.promise(() => store.people.byId(id)),
    { concurrency: "unbounded" },
  );
  const names = new Map(people.flatMap((p) => (p === undefined ? [] : [[p.id, p.name] as const])));
  return releases.map((r): typeof Release.Type => {
    const createdAt = createdAtOf(r.id);
    const author = r.createdBy === undefined ? undefined : names.get(r.createdBy);
    return {
      id: r.id,
      serviceId: r.serviceId,
      number: r.number,
      imageDigest: r.imageDigest,
      status: r.status,
      ...(r.imageRepository === undefined ? {} : { repository: r.imageRepository }),
      ...(createdAt === undefined ? {} : { createdAt }),
      ...(author === undefined ? {} : { author }),
    };
  });
});

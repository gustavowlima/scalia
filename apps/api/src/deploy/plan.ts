// Desired-state diff for one service's replicas (T039 convergence). Pure and deterministic:
// the same input always yields the same plan, whatever the input order.
// Make-before-break: every create comes before every remove. Health gating is the engine's job.

export type Replica = { readonly releaseNumber: number; readonly replicaId: string };

export type ReplicaAction = {
  readonly kind: "create" | "remove";
  readonly releaseNumber: number;
  readonly replicaId: string;
};

const keyOf = (replica: Replica): string => `${replica.releaseNumber}/${replica.replicaId}`;

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const byReplica = (a: Replica, b: Replica): number =>
  a.releaseNumber - b.releaseNumber || compareText(a.replicaId, b.replicaId);

const uniqueBy = (replicas: ReadonlyArray<Replica>): Array<Replica> =>
  [...new Map(replicas.map((replica) => [keyOf(replica), replica])).values()].sort(byReplica);

export const plan = (
  current: ReadonlyArray<Replica>,
  desired: ReadonlyArray<Replica>,
): ReadonlyArray<ReplicaAction> => {
  const have = uniqueBy(current);
  const want = uniqueBy(desired);
  const haveKeys = new Set(have.map(keyOf));
  const wantKeys = new Set(want.map(keyOf));
  const creates = want
    .filter((replica) => !haveKeys.has(keyOf(replica)))
    .map((replica) => ({ kind: "create" as const, ...replica }));
  const removes = have
    .filter((replica) => !wantKeys.has(keyOf(replica)))
    .map((replica) => ({ kind: "remove" as const, ...replica }));
  return [...creates, ...removes];
};

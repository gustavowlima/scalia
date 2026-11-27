// Release retention and rollback target choice (T044). Pure: the caller passes in the ids
// that a running operation still references, read from the operation store.

export type ReleaseStatus = "pending" | "deploying" | "live" | "superseded" | "failed";

export type ReleaseRef = {
  readonly id: string;
  readonly number: number;
  readonly status: ReleaseStatus;
};

export type Retention = {
  readonly kept: ReadonlyArray<ReleaseRef>;
  readonly deleted: ReadonlyArray<ReleaseRef>;
};

export type RollbackError = {
  readonly _tag: "NoRollbackTarget";
  readonly cause: string;
  readonly fix: string;
};

export type RollbackChoice =
  | { readonly ok: true; readonly release: ReleaseRef }
  | { readonly ok: false; readonly error: RollbackError };

const newestFirst = (a: ReleaseRef, b: ReleaseRef): number => b.number - a.number;

// Keeps the newest `keep` releases by number. The live release and any referenced release
// are kept even when they fall outside that window.
export const keepReleases = (
  releases: ReadonlyArray<ReleaseRef>,
  keep = 10,
  referencedIds: ReadonlyArray<string> = [],
): Retention => {
  const referenced = new Set(referencedIds);
  const sorted = [...releases].sort(newestFirst);
  const isKept = (release: ReleaseRef, index: number): boolean =>
    index < keep || release.status === "live" || referenced.has(release.id);
  return {
    kept: sorted.filter(isKept),
    deleted: sorted.filter((release, index) => !isKept(release, index)),
  };
};

// Newest superseded release below the live one. Pass the retained list (kept from keepReleases),
// so a deleted release can never be chosen. Failed or never-live releases are not targets.
export const rollbackTarget = (
  releases: ReadonlyArray<ReleaseRef>,
  liveNumber: number,
): RollbackChoice => {
  const target = releases
    .filter((release) => release.number < liveNumber && release.status === "superseded")
    .sort(newestFirst)[0];
  if (target === undefined) {
    return {
      ok: false,
      error: {
        _tag: "NoRollbackTarget",
        cause: `No retained superseded release is older than live release ${liveNumber}.`,
        fix: "Raise the retention count or deploy a new release; a rollback needs a retained predecessor.",
      },
    };
  }
  return { ok: true, release: target };
};

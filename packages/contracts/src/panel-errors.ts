import { Schema } from "effect";

// Procedure-specific errors of the panel contract (panel.ts), named in rpc.md. Every error carries cause and fix (FR-072).
const Explained = { cause: Schema.String, fix: Schema.String };

export class SlugTaken extends Schema.TaggedError<SlugTaken>()("SlugTaken", Explained) {}
export class LastOwner extends Schema.TaggedError<LastOwner>()("LastOwner", Explained) {}
export class ExpiryRequired extends Schema.TaggedError<ExpiryRequired>()(
  "ExpiryRequired",
  Explained,
) {}
export class ImageNotDigest extends Schema.TaggedError<ImageNotDigest>()(
  "ImageNotDigest",
  Explained,
) {}
export class SignatureInvalid extends Schema.TaggedError<SignatureInvalid>()(
  "SignatureInvalid",
  Explained,
) {}
export class NoCapacity extends Schema.TaggedError<NoCapacity>()("NoCapacity", Explained) {}
export class ReleaseNotRetained extends Schema.TaggedError<ReleaseNotRetained>()(
  "ReleaseNotRetained",
  Explained,
) {}
export class RecentMfaRequired extends Schema.TaggedError<RecentMfaRequired>()(
  "RecentMfaRequired",
  Explained,
) {}
export class StorageTestFailed extends Schema.TaggedError<StorageTestFailed>()(
  "StorageTestFailed",
  Explained,
) {}
export class InUse extends Schema.TaggedError<InUse>()("InUse", Explained) {}
export class StorageRequired extends Schema.TaggedError<StorageRequired>()(
  "StorageRequired",
  Explained,
) {}
export class OutsideRetention extends Schema.TaggedError<OutsideRetention>()(
  "OutsideRetention",
  Explained,
) {}
export class DrainWouldBreakAvailability extends Schema.TaggedError<DrainWouldBreakAvailability>()(
  "DrainWouldBreakAvailability",
  Explained,
) {}
export class HostTaken extends Schema.TaggedError<HostTaken>()("HostTaken", Explained) {}
export class NotVerified extends Schema.TaggedError<NotVerified>()("NotVerified", Explained) {}
export class RateLimited extends Schema.TaggedError<RateLimited>()("RateLimited", Explained) {}

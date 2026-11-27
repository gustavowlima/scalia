import { Schema } from "effect";

// Field rules from specs/001-foundation-mvp/data-model.md.
export const Slug = Schema.String.check(Schema.isPattern(/^[a-z0-9-]{3,40}$/));

export const SecretName = Schema.String.check(Schema.isPattern(/^[A-Z_][A-Z0-9_]*$/));

export const Port = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }));

export const Replicas = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

// Only digests are accepted; tags are refused (FR-010).
export const ImageDigest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/));

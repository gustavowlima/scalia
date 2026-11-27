import { Schema } from "effect";

// Every error carries a cause and a fix so the CLI and API can tell the user what to do (FR-072).
const Explained = { cause: Schema.String, fix: Schema.String };

export class Unauthenticated extends Schema.TaggedError<Unauthenticated>()(
  "Unauthenticated",
  Explained,
) {}

export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", Explained) {}

export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", Explained) {}

export class Conflict extends Schema.TaggedError<Conflict>()("Conflict", Explained) {}

export class ValidationError extends Schema.TaggedError<ValidationError>()("ValidationError", {
  ...Explained,
  field: Schema.String,
}) {}

export class DuplicateRequest extends Schema.TaggedError<DuplicateRequest>()(
  "DuplicateRequest",
  Explained,
) {}

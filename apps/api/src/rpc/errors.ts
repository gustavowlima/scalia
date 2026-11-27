import { Schema } from "effect";

// A procedure whose backing module or driver is not built yet. cause names the missing piece, fix says what to build.
// Not in the wire contract (packages/contracts is read only), so the handler dies with it and the caller sees a defect.
export class NotImplemented extends Schema.TaggedError<NotImplemented>()("NotImplemented", {
  cause: Schema.String,
  fix: Schema.String,
}) {}

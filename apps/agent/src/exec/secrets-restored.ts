// Whether secrets.restore has run in this agent-exec process. The redactor learns the exact secret values only when it runs, so
// until then a log line can carry a secret unredacted, and replica.logs is refused (agent-exec.ts). The flag lives in a service,
// not a module variable: the live host builds it once (AgentHostLayer, in hostRuntime), and a test with its own layer starts
// false. A restart starts false too. A successful restore that finds no secret still sets it, so a VM without secrets is served.

import { Context, Effect, Layer, Ref } from "effect";

export class SecretsRestored extends Context.Service<SecretsRestored>()("agent/SecretsRestored", {
  make: Effect.gen(function* () {
    const flag = yield* Ref.make(false);
    return {
      isRestored: Ref.get(flag),
      markRestored: Ref.set(flag, true),
    };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}

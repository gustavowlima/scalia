// The one lock of the exec process. Each socket connection is served on its own loop, so two requests can interleave at
// any await: a disk.wipe check could pass, then a replica.start run before the wipe removes anything. Every request (an
// operation or a query) takes this lock for its whole check, plan and run, so a request sees the host as the previous one
// left it. The lock is
// a service built once per host layer: the live host builds it once in hostRuntime, and a test with its own layer gets
// its own lock.

import { Context, Layer, Semaphore } from "effect";

export class ExecLock extends Context.Service<ExecLock>()("agent/ExecLock", {
  make: Semaphore.make(1),
}) {
  static readonly layer = Layer.effect(this, this.make);
}

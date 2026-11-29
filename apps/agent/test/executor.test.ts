// The reconciler's executor (T029, ADR-007). On the exec side, replicas are the Quadlet units installed under QUADLET_DIR,
// and systemd says which run (listReplicas). On the agent-net side, the executor asks agent-exec for them and sends each
// start and stop as one typed operation over the exec socket. agent-net runs no command itself.
import { expect, test } from "bun:test";
import { Effect, FileSystem, Layer, PlatformError } from "effect";
import { QUADLET_DIR } from "@/exec/agent-exec";
import { listReplicas, REPLICA_DESCRIPTION } from "@/exec/replicas";
import { ExecutorError, execExecutor } from "@/reconcile/executor";
import { withExecServer } from "./support/exec-server";
import { fakeCommandRunner } from "./support/fake-host";
import { fakeLink } from "./support/fake-link";

const IMAGE = `registry.internal/app@sha256:${"c".repeat(64)}`;
// A replica unit as renderReplicaUnit writes it: its description is the replica marker.
const unitFile = (image: string) =>
  `[Unit]\nDescription=${REPLICA_DESCRIPTION}x\n\n[Container]\nImage=${image}\n`;

const notFound = (method: string, path: string) =>
  PlatformError.systemError({
    _tag: "NotFound",
    module: "FileSystem",
    method,
    pathOrDescriptor: path,
  });

// A filesystem with only the given files; anything else is not found.
const quadlets = (files: Record<string, string>) =>
  FileSystem.layerNoop({
    readDirectory: (path) =>
      path === QUADLET_DIR
        ? Effect.succeed(
            Object.keys(files)
              .filter((file) => file.startsWith(`${QUADLET_DIR}/`))
              .map((file) => file.slice(QUADLET_DIR.length + 1)),
          )
        : Effect.fail(notFound("readDirectory", path)),
    readFileString: (path) =>
      files[path] !== undefined
        ? Effect.succeed(files[path])
        : Effect.fail(notFound("readFileString", path)),
  });

test("the running replicas are the installed units whose service is active, with the image from the unit file", async () => {
  const runner = fakeCommandRunner(() => ({ exitCode: 3, output: "active\ninactive" }));
  const layer = Layer.mergeAll(
    runner.layer,
    quadlets({
      [`${QUADLET_DIR}/api-1.container`]: unitFile(IMAGE),
      [`${QUADLET_DIR}/api-2.container`]: unitFile(IMAGE),
      [`${QUADLET_DIR}/no-image.container`]: "[Container]\nExec=sleep\n",
      [`${QUADLET_DIR}/notes.txt`]: "not a unit",
    }),
  );
  const running = await Effect.runPromise(listReplicas.pipe(Effect.provide(layer)));
  expect(running).toEqual([{ id: "api-1", image: IMAGE }]);
  // systemctl is asked about the two units that carry an image, in order, and about nothing else.
  expect(runner.calls).toEqual([["systemctl", "is-active", "api-1.service", "api-2.service"]]);
});

// Bug agent-units-listed-as-replicas: the agent's own Quadlet services (agent-net, the edge Caddy) and an operator's unit
// carry an image too. Only a unit with the replica marker is a replica.
test("the agent's own Quadlet services and an operator's unit are not replicas", async () => {
  const runner = fakeCommandRunner(() => ({
    exitCode: 0,
    output: "active\nactive\nactive\nactive",
  }));
  const other = (description: string) =>
    `[Unit]\nDescription=${description}\n\n[Container]\nImage=${IMAGE}\n`;
  const layer = Layer.mergeAll(
    runner.layer,
    quadlets({
      [`${QUADLET_DIR}/api-1.container`]: unitFile(IMAGE),
      [`${QUADLET_DIR}/scalia-agent-net.container`]: other(
        "Scalia agent-net (panel link, registration, DNS; unprivileged)",
      ),
      [`${QUADLET_DIR}/scalia-caddy.container`]: other("Caddy edge proxy (Scalia)"),
      [`${QUADLET_DIR}/grafana.container`]: other("the operator's own service"),
    }),
  );
  const running = await Effect.runPromise(listReplicas.pipe(Effect.provide(layer)));
  expect(running).toEqual([{ id: "api-1", image: IMAGE }]);
});

test("with no installed units, nothing is running and systemctl is not asked", async () => {
  const runner = fakeCommandRunner();
  const layer = Layer.mergeAll(runner.layer, quadlets({}));
  expect(await Effect.runPromise(listReplicas.pipe(Effect.provide(layer)))).toEqual([]);
  expect(runner.calls).toEqual([]);
});

// The id is refused by agent-exec before any command runs: a unit name is checked by the operation's schema there.
test("a replica id that is not a unit name is refused by agent-exec, and no systemctl runs", async () => {
  await withExecServer({}, async ({ link, calls }) => {
    const error = await execExecutor(link)
      .start({ id: "Bad Name", image: IMAGE })
      .then(
        () => undefined,
        (refusal: unknown) => refusal,
      );
    expect(error).toBeInstanceOf(ExecutorError);
    if (error instanceof ExecutorError) {
      expect(error.message).toContain("service.start");
      expect(error.fix.length).toBeGreaterThan(0);
    }
    expect(calls).toEqual([]);
  });
});

// agent-net side: the executor is a mapping over the link. Its calls are typed; the link decides what runs.
test("the net executor lists through agent-exec and sends each start and stop as one typed operation", async () => {
  const fake = fakeLink({ replicas: [{ id: "api-1", image: IMAGE }] });
  const executor = execExecutor(fake.link);
  expect(await executor.list()).toEqual([{ id: "api-1", image: IMAGE }]);
  await executor.start({ id: "api-1", image: IMAGE });
  await executor.stop({ id: "api-1", image: IMAGE });
  expect(fake.calls).toEqual(["replicas.list", "service.start api-1", "service.stop api-1"]);
  expect(fake.operations).toEqual([
    { op: "service.start", unit: "api-1" },
    { op: "service.stop", unit: "api-1" },
  ]);
});

test("a refusal of agent-exec reaches the reconciler as an ExecutorError with its cause and fix", async () => {
  const fake = fakeLink({
    refuse: {
      "service.start api-1": {
        cause: "systemctl start api-1.service exited 5",
        fix: "the unit must be installed first (quadlet.apply)",
      },
    },
  });
  const error = await execExecutor(fake.link)
    .start({ id: "api-1", image: IMAGE })
    .then(
      () => undefined,
      (refusal: unknown) => refusal,
    );
  expect(error).toBeInstanceOf(ExecutorError);
  if (error instanceof ExecutorError) {
    expect(error.message).toBe("systemctl start api-1.service exited 5");
    expect(error.fix).toBe("the unit must be installed first (quadlet.apply)");
  }
});

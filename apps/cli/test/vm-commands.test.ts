import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunHttpServer, BunServices } from "@effect/platform-bun";
import {
  RegistrationToken,
  Vm,
  VmActionRequest,
  VmCreateRegistrationTokenRequest,
  VmGetRequest,
  VmListRequest,
} from "@scalia/contracts";
import { Effect, type FileSystem, Layer, ManagedRuntime, type Path, Schema } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { Rpc, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc";
import { writeConfig } from "@/config";
import { panelClient } from "@/rpc-client";

// T075: scalia vm token, vm uncordon and leaving maintenance call the procedures the panel offers.
const FakeGroup = RpcGroup.make(
  Rpc.make("vm.list", { payload: VmListRequest, success: Schema.Array(Vm) }),
  Rpc.make("vm.get", { payload: VmGetRequest, success: Vm }),
  Rpc.make("vm.createRegistrationToken", {
    payload: VmCreateRegistrationTokenRequest,
    success: RegistrationToken,
  }),
  Rpc.make("vm.uncordon", { payload: VmActionRequest, success: Vm }),
  Rpc.make("vm.maintenanceExit", { payload: VmActionRequest, success: Vm }),
);
const asked: Array<{ readonly tag: string; readonly payload: unknown }> = [];
const vm = (state: string) => ({ id: "vm-1", orgId: "org-1", name: "a", roles: ["worker"], state });
const handlers = FakeGroup.toLayer({
  "vm.list": () =>
    Effect.succeed([
      vm("cordoned"),
      {
        ...vm("ready"),
        id: "vm-2",
        name: "b",
        os: { id: "ubuntu", version: "24.04", kernel: "6.8.0-48-generic" },
      },
      {
        ...vm("ready"),
        id: "vm-3",
        name: "c",
        os: { id: "arch", version: "", kernel: "6.12.1-arch1-1" },
      },
    ]),
  "vm.get": () => Effect.succeed(vm("ready")),
  "vm.createRegistrationToken": (payload) =>
    Effect.sync(() => {
      asked.push({ tag: "vm.createRegistrationToken", payload });
      return { token: "tok-once", expiresAt: payload.expiresAt };
    }),
  "vm.uncordon": (payload) =>
    Effect.sync(() => {
      asked.push({ tag: "vm.uncordon", payload });
      return vm("ready");
    }),
  "vm.maintenanceExit": (payload) =>
    Effect.sync(() => {
      asked.push({ tag: "vm.maintenanceExit", payload });
      return vm("ready");
    }),
});
const runtime = ManagedRuntime.make(
  HttpRouter.serve(
    RpcServer.layerHttp({ group: FakeGroup, path: "/rpc", protocol: "http" }).pipe(
      Layer.provide(handlers),
      Layer.provide(RpcSerialization.layerJson),
    ),
    { disableLogger: true },
  ).pipe(Layer.provideMerge(BunHttpServer.layer({ port: 0 }))),
);
type FilesEffect<A, E> = Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>;
const run = <A, E>(effect: FilesEffect<A, E>) =>
  Effect.runPromise(effect.pipe(Effect.provide(BunServices.layer)));

let dir = "";
let url = "";
beforeAll(async () => {
  const server = await runtime.runPromise(HttpServer.HttpServer);
  if (server.address._tag === "UnixPathAddress") throw new Error("TCP only");
  url = `http://127.0.0.1:${server.address.port}`;
});
afterAll(async () => {
  await runtime.dispose();
  Reflect.deleteProperty(process.env, "SCALIA_CONFIG_DIR");
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  asked.length = 0;
  dir = mkdtempSync(join(tmpdir(), "scalia-vm-"));
  process.env.SCALIA_CONFIG_DIR = dir;
  await run(writeConfig({ panelUrl: url, panelToken: "token-1", orgId: "org-1" }));
});

test("vm token asks for a 24 h token with the given roles", async () => {
  const before = Date.now();
  const issued = await run(panelClient.issueVmToken({ roles: ["worker", "edge"] }));
  expect(issued.token).toBe("tok-once");
  const sent = Schema.decodeUnknownSync(VmCreateRegistrationTokenRequest)(asked[0]?.payload);
  expect(sent.roles).toEqual(["worker", "edge"]);
  expect(sent.orgId).toBe("org-1");
  const lifetime = new Date(sent.expiresAt).getTime() - before;
  expect(lifetime).toBeGreaterThan(23 * 3_600_000);
  expect(lifetime).toBeLessThanOrEqual(24 * 3_600_000 + 60_000);
});

test("vm uncordon and leaving maintenance call their procedures for the named VM", async () => {
  await run(panelClient.uncordonVm({ vm: "a" }));
  await run(panelClient.setVmMaintenance({ vm: "a", enabled: false }));
  expect(asked.map((call) => call.tag)).toEqual(["vm.uncordon", "vm.maintenanceExit"]);
  for (const call of asked)
    expect(Schema.decodeUnknownSync(VmActionRequest)(call.payload).vmId).toBe("vm-1");
});

// spec vm-reenroll (FR-005): vm token --vm issues a token bound to the named VM, with that VM's own roles.
test("vm token --vm binds the token to the named VM, with its roles", async () => {
  await run(panelClient.issueVmToken({ roles: [], vm: "a" }));
  const sent = Schema.decodeUnknownSync(VmCreateRegistrationTokenRequest)(asked[0]?.payload);
  expect(sent.vmId).toBe("vm-1");
  expect(sent.roles).toEqual(["worker"]);
});

// spec os-agnostic-hosts (FR-002): vm list shows the operating system each VM reported, and nothing for one that has not.
test("vm list shows each VM's reported operating system", async () => {
  const vms = await run(panelClient.listVms());
  expect(vms.map((item) => item.os)).toEqual([
    undefined,
    "ubuntu 24.04, kernel 6.8.0-48-generic",
    "arch, kernel 6.12.1-arch1-1",
  ]);
});

// Bug vm-list-hides-name: vm get, cordon, drain and token --vm select a VM by its name, so vm list must show that name.
test("vm list gives each VM's name, the one the other vm commands take", async () => {
  const vms = await run(panelClient.listVms());
  expect(vms.map((item) => item.name)).toEqual(["a", "b", "c"]);
});

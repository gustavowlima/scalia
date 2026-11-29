import { afterEach, expect, test } from "bun:test";
import { BunHttpClient } from "@effect/platform-bun";
import { AgentRegistrationRequest } from "@scalia/contracts";
import { Effect, Layer, Schema } from "effect";
import { registerVm } from "@/net/registration";
import { fakeLink } from "./support/fake-link";

const TOKEN = "registration-token-A1";
// The public halves agent-exec provisions. The private WireGuard key is only here to prove it never reaches the body.
const WG_PRIVATE = "yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=";
const WG_PUBLIC = `${"B".repeat(43)}=`;
const DELIVERY_PUBLIC = `${"A".repeat(87)}=`;
const IDENTITY_PEM =
  "-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEAAAA\n-----END PUBLIC KEY-----\n";
const OS = { id: "ubuntu", version: "24.04", kernel: "6.8.0-48-generic" };
const CERTIFICATE =
  "-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIUabc123==\n-----END CERTIFICATE-----\n";
const HARDWARE = { kvm: true, vtpm: false, cpus: 4, memoryMb: 8192, diskMb: 51200 };

let server: ReturnType<typeof Bun.serve> | undefined;

afterEach(() => {
  server?.stop(true);
  server = undefined;
});

// The fake panel: it records each body it receives and answers with the registration response.
const panel = (status = 200) => {
  const bodies: unknown[] = [];
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname !== "/agent/register") return new Response("nope", { status: 404 });
      bodies.push(await request.json());
      if (status !== 200) return new Response("token used", { status });
      return Response.json({ certificatePem: CERTIFICATE, vmId: "vm-1", panelVersion: "0.1.0" });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, bodies };
};

// The link answers the key and host queries; agent-exec would make the keys and read the host.
const link = () =>
  fakeLink({
    keys: {
      deliveryPublicKey: DELIVERY_PUBLIC,
      identityPublicPem: IDENTITY_PEM,
      wireguardPublicKey: WG_PUBLIC,
    },
    host: { os: OS, hardware: HARDWARE },
  }).link;

const register = (url: string) =>
  Effect.runPromise(
    registerVm({ panelUrl: url, token: TOKEN, link: link() }).pipe(
      Effect.match({
        onFailure: (error) => ({ ok: false as const, error }),
        onSuccess: (value) => ({ ok: true as const, value }),
      }),
      Effect.provide(Layer.mergeAll(BunHttpClient.layer)),
    ),
  );

test("registration posts the keys and the token to /agent/register and returns the certificate", async () => {
  const fake = panel();
  const result = await register(fake.url);
  expect(result).toEqual({
    ok: true,
    value: { certificatePem: CERTIFICATE, vmId: "vm-1", panelVersion: "0.1.0" },
  });
  expect(fake.bodies.length).toBe(1);
  const body = fake.bodies[0];
  const decoded = Schema.decodeUnknownSync(AgentRegistrationRequest)(body);
  expect(decoded.token).toBe(TOKEN);
  expect(decoded.wireguardPublicKey).toBe(WG_PUBLIC);
  expect(decoded.deliveryPublicKey).toBe(DELIVERY_PUBLIC);
  expect(decoded.csrPublicKeyPem).toContain("BEGIN PUBLIC KEY");
  // The WireGuard private key never goes to the panel.
  expect(JSON.stringify(body)).not.toContain(WG_PRIVATE);
});

test("a panel refusal is a transport refusal with a fix that names the token", async () => {
  const fake = panel(409);
  const result = await register(fake.url);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error.kind).toBe("transport");
    expect(result.error.fix).toContain("registration token");
    expect(JSON.stringify(result.error)).not.toContain(TOKEN);
  }
});

// POST /agent/register (FR-060): the one-time call a new VM makes before it has a certificate. The registration token
// is checked against the stored hash (vms/registration.ts), the VM record is created, and the CSR key is signed by the
// CA through CertificateIssuer. The token is never echoed in a refusal.
//
// Single use is the claim port (agent/registration-claims.ts): the claim is stored in the database, so a restart of the
// panel does not make a used token usable again. The delivery key, the WireGuard key, the host facts and the OS digest
// are validated but not stored: VmRecord has no field for them. The OS digest is recorded as the VM's expected digest
// (ExpectedOsDigest), the baseline the boot reports are checked against. The delivery key is recorded on the VM row
// (VmDeliveryKey): the edge source needs it to seal a certificate to the edge. The WireGuard key and the host facts stay
// unstored.
import {
  AGENT_REGISTER_PATH,
  type AgentRefusal,
  AgentRegistrationRequest,
  AgentRegistrationResponse,
} from "@scalia/contracts";
import { Clock, Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { ExpectedOsDigest } from "@/agent/boot-report";
import { VmDeliveryKey } from "@/agent/delivery-key";
import {
  type RegistrationClaimShape,
  RegistrationClaims,
  registrationClaimsMemory,
} from "@/agent/registration-claims";
import { CertificateIssuer } from "@/agent/rpc";
import { firstFreeIndex, nextVmWgIp, VM_BLOCKS } from "@/network/ipam";
import { PanelStore } from "@/rpc/store";
import { consumeRegistrationToken, type RegistrationTokenRecord } from "@/vms/registration";

// The mesh endpoint of a VM: the first address of X-Forwarded-For (set by the TLS terminator in front of the panel) on the
// WireGuard port. Only an IPv4 address is accepted.
export const MESH_PORT = 51820;
export const endpointOf = (forwarded: string | undefined): string | undefined => {
  const first = forwarded?.split(",")[0]?.trim() ?? "";
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(first) ? `${first}:${MESH_PORT}` : undefined;
};

const refused = (status: number, cause: string, fix: string) =>
  HttpServerResponse.jsonUnsafe({ cause, fix }, { status });

// The registration handler.
// The claim port is passed in (not yielded here): HttpRouter.add types its requirements as route requirements, and
// the port is supplied by agentRegisterRoute's Layer.provide, not by the route.
const register = (
  panelVersion: string,
  claims: RegistrationClaimShape,
  onEdgeRegistered: () => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const store = yield* PanelStore;
    const issuer = yield* CertificateIssuer;
    const expected = yield* ExpectedOsDigest;
    const deliveryKeys = yield* VmDeliveryKey;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const parsed = yield* HttpServerRequest.schemaBodyJson(AgentRegistrationRequest).pipe(
      Effect.option,
    );
    if (Option.isNone(parsed))
      return refused(
        400,
        "the registration body does not match the registration contract",
        "Send token, csrPublicKeyPem, osDigest, hardware, deliveryPublicKey and wireguardPublicKey as JSON",
      );
    const body = parsed.value;
    const now = yield* Clock.currentTimeMillis;
    // The records are read through the Promise port; the token is matched by the pure consume rule.
    const records = yield* Effect.promise(() => store.registrationTokens.list());
    const matched = yield* findMatch(records, claims.isClaimed, body.token, now);
    if (matched === undefined)
      return refused(
        401,
        "no registration token matches, or the token was used or has expired",
        "Create a new registration token with vm.createRegistrationToken and register the VM before it expires",
      );

    // A token bound to a VM enrolls that VM again (spec vm-reenroll): checked before anything is signed or claimed.
    const bound =
      matched.vmId === undefined
        ? undefined
        : yield* Effect.promise(() => store.vms.get(matched.vmId ?? ""));
    if (matched.vmId !== undefined) {
      if (bound === undefined || bound.orgId !== matched.orgId || bound.state === "decommissioned")
        return refused(
          409,
          `the registration token is for VM ${matched.vmId}, which is not an active VM of the token's organization`,
          "Issue a token for an active VM of this organization (scalia vm token --vm <name>), or a token for a new VM",
        );
    }
    // The certificate is signed before the token is claimed, so a refused CSR leaves the token usable.
    const vmId = bound?.id ?? crypto.randomUUID();
    const signed = yield* issuer.renew(vmId, body.csrPublicKeyPem).pipe(
      Effect.match({
        onFailure: (refusal: AgentRefusal) => ({ ok: false as const, cause: refusal.cause }),
        onSuccess: (certificate) => ({ ok: true as const, certificate }),
      }),
    );
    if (!signed.ok)
      return refused(
        400,
        signed.cause,
        "Fix the cause named above; the token is not used up, so it can be sent again",
      );

    const won = yield* claims.claim({ tokenHash: matched.tokenHash, vmId, now });
    if (!won)
      return refused(
        401,
        "the registration token was used by another request",
        "Create a new registration token for the next VM",
      );

    const endpoint = endpointOf(request.headers["x-forwarded-for"]);
    const reply = () =>
      HttpServerResponse.schemaJson(AgentRegistrationResponse)(
        { certificatePem: signed.certificate.certificatePem, vmId, panelVersion },
        { status: 200 },
      );
    // Re-enrollment (FR-002): the VM keeps its id, name, roles, block, mesh address, state and expected digest; only the keys,
    // the endpoint and the host facts it sends now are recorded (they may be new after a reinstall).
    if (bound !== undefined) {
      yield* Effect.promise(() =>
        store.vms.put({
          ...bound,
          capabilities: body.hardware,
          wgPublicKey: body.wireguardPublicKey,
          ...(endpoint === undefined ? {} : { wgEndpoint: endpoint }),
        }),
      );
      yield* deliveryKeys.record(vmId, body.deliveryPublicKey);
      if (bound.roles.includes("edge")) yield* onEdgeRegistered();
      return yield* reply();
    }

    // The VM's /22 block is its own: the next free index, so two VMs never share an address block (spec 004).
    const blocks = yield* Effect.promise(() => store.vms.replicaBlocks());
    const block = firstFreeIndex(blocks, VM_BLOCKS);
    if (block === undefined)
      return refused(
        409,
        `all ${VM_BLOCKS} replica blocks are taken`,
        "Remove a VM that is no longer used, then register this one again",
      );
    // The VM's WireGuard address is its own too: the first free one of 10.200.0.0/16 (spec vm-firewall-ruleset, FR-008).
    const heldAddresses = yield* Effect.promise(() => store.vms.list()).pipe(
      Effect.map((vms) => vms.flatMap((vm) => (vm.wgIp === undefined ? [] : [vm.wgIp]))),
    );
    const wgAddress = nextVmWgIp(heldAddresses);
    if (!wgAddress.ok) return refused(409, wgAddress.cause, wgAddress.fix);
    yield* Effect.promise(() =>
      store.vms.put({
        id: vmId,
        orgId: matched.orgId,
        name: `vm-${vmId.slice(0, 8)}`,
        roles: [...matched.roles],
        state: "registering",
        replicaBlock: String(block),
        wgIp: wgAddress.value,
        // The host facts the VM sent (T073): the scheduler can place on it before its first boot report arrives.
        capabilities: body.hardware,
        // spec wireguard-mesh (FR-001): the key the VM made, and the address it registered from (the TLS terminator's
        // X-Forwarded-For) on the mesh port. ponytail: a VM behind NAT needs an endpoint it declares itself.
        wgPublicKey: body.wireguardPublicKey,
        ...(endpoint === undefined ? {} : { wgEndpoint: endpoint }),
      }),
    );
    // The digest the VM booted with is the baseline its boot reports are checked against (T073): a later digest that
    // differs is drift. It is written after the row exists, because the record is an update of that row.
    yield* expected.record(vmId, body.osDigest);
    // Second write, after the row exists, as the digest is. ponytail: one write with the insert once VmRecord carries
    // the key (rpc/store.ts is outside this change); until then a failure here leaves the row without a key.
    yield* deliveryKeys.record(vmId, body.deliveryPublicKey);
    // An edge is in every ruleset that names the edges (spec vm-firewall-ruleset, FR-004): the rulesets are re-sent now.
    if (matched.roles.includes("edge")) yield* onEdgeRegistered();
    return yield* reply();
  });

// The first stored token that matches, is unused and has not expired, and has no claim yet. Only the token's hash is
// compared (inside consumeRegistrationToken), so the presented token is not kept by this function.
const findMatch = (
  records: ReadonlyArray<RegistrationTokenRecord>,
  isClaimed: (tokenHash: string) => Effect.Effect<boolean>,
  token: string,
  now: number,
): Effect.Effect<RegistrationTokenRecord | undefined> =>
  Effect.gen(function* () {
    for (const record of records) {
      if (!consumeRegistrationToken(record, token, now).ok) continue;
      if (yield* isClaimed(record.tokenHash)) continue;
      return record;
    }
    return undefined;
  });

// The route layer. The claim port is given by the caller; the default is the in-memory set (tests and the in-memory
// mode). The panel passes the database adapter (registrationClaimsPostgres), so the claim outlives the process.
// onEdgeRegistered runs after an edge VM is recorded; the server wires it to the firewall re-apply (index.ts). Its failures are
// the wiring's to log: a re-apply that fails does not undo the registration.
export const agentRegisterRoute = (
  panelVersion: string,
  claims: Layer.Layer<RegistrationClaims> = registrationClaimsMemory,
  onEdgeRegistered: () => Effect.Effect<void> = () => Effect.void,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const port = yield* RegistrationClaims;
      return HttpRouter.add(
        "POST",
        AGENT_REGISTER_PATH,
        register(panelVersion, port, onEdgeRegistered),
      );
    }),
  ).pipe(Layer.provide(claims));

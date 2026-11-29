// The bridge of a (project, environment) pair on a VM (T050; BridgeName in packages/contracts/src/agent-operations.ts).
// Pure: the same environment id always gives the same name, so the replica path and the bridge.apply sender agree without a
// table (spec 003, Decision 1). Two environments on one VM could share an 8-hex prefix; that collision is not detected yet
// (spec 004, Out of Scope; recorded as debt).
export const pairBridgeName = (envId: string): string => {
  const digest = new Bun.CryptoHasher("sha256").update(envId).digest("hex");
  return `scalia-${digest.slice(0, 8)}`;
};

// The MTU of every pair bridge (spec 004, FR-003): the WireGuard overlay's MTU (network/wireguard.ts).
export const PAIR_BRIDGE_MTU = 1420;

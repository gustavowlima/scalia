// nftables ruleset for one VM (ADR-023). Applied atomically by the agent with `nft -f`.
// Order matters: antispoofing and the metadata drop run first, then same-pair traffic, then the private-range drops
// (replicas live inside 10.0.0.0/8, so the same-pair accept must come before them). The chain policy is drop; the
// last accept is public internet egress, which ADR-023 allows by default with masquerade.
export type PairSet = {
  readonly name: string;
  readonly bridge: string;
  readonly addresses: ReadonlyArray<string>;
  // TCP ports the edges may reach on this pair's replicas (ADR-023: "portas declaradas das réplicas").
  readonly ingress?: ReadonlyArray<number>;
};

const SET_NAME = /^[a-z0-9_]{1,48}$/;
const BRIDGE = /^scalia-[0-9a-f]{8}$/;
const ADDRESS = /^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/;
// The WireGuard interface and its address space: replica blocks (10.96.0.0/12) and VM addresses (10.200.0.0/16).
const WG_INTERFACE = "wg0";
const WG_SOURCES = "{ 10.96.0.0/12, 10.200.0.0/16 }";
const METADATA_ADDRESS = "169.254.169.254";
const PRIVATE_RANGES =
  "{ 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, 169.254.0.0/16 }";

const portList = (ports: ReadonlyArray<number>): string => {
  for (const port of ports)
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error(`invalid port ${port}`);
  return ports.length === 1 ? String(ports[0]) : `{ ${ports.join(", ")} }`;
};

// `edges` are the WireGuard addresses of the edge VMs: the only peers that may reach a replica's declared ports. A peer that is
// not an edge (another project's replica, on a VM that did not filter) is refused by the rule of the receiving VM too.
export const renderNftables = (
  pairs: ReadonlyArray<PairSet>,
  edges: ReadonlyArray<string> = [],
): string => {
  for (const edge of edges)
    if (!ADDRESS.test(edge)) throw new Error(`invalid edge address "${edge}"`);
  // Every declared port is checked, whether or not an edge is listed: a bad port is refused before anything is rendered.
  for (const pair of pairs) if (pair.ingress !== undefined) portList(pair.ingress);
  const sets = pairs.map((pair) => {
    if (!SET_NAME.test(pair.name)) throw new Error(`invalid set name "${pair.name}"`);
    if (!BRIDGE.test(pair.bridge)) throw new Error(`invalid bridge name "${pair.bridge}"`);
    for (const address of pair.addresses)
      if (!ADDRESS.test(address)) throw new Error(`invalid address "${address}"`);
    return `  set ${pair.name} {\n    type ipv4_addr\n    elements = { ${pair.addresses.join(", ")} }\n  }`;
  });
  // Antispoofing: a container bridge may send only addresses of its own pair.
  const bridgeAntispoof = pairs.map(
    (pair) => `    iifname "${pair.bridge}" ip saddr != @${pair.name} drop`,
  );
  // Edges reach replicas over WireGuard; a peer may send only from the replica or VM address space.
  const wgAntispoof = `    iifname "${WG_INTERFACE}" ip saddr != ${WG_SOURCES} drop`;
  // Declared ports open to the edges only. Without an edge listed, no port is opened to the mesh.
  const ingress =
    edges.length === 0
      ? []
      : pairs
          .filter((pair) => pair.ingress !== undefined && pair.ingress.length > 0)
          .map(
            (pair) =>
              `    iifname "${WG_INTERFACE}" ip saddr @edges ip daddr @${pair.name} tcp dport ${portList(pair.ingress ?? [])} accept`,
          );
  const edgeSet =
    edges.length === 0
      ? []
      : [`  set edges {\n    type ipv4_addr\n    elements = { ${edges.join(", ")} }\n  }`];
  const accepts = pairs.map((pair) => `    ip saddr @${pair.name} ip daddr @${pair.name} accept`);
  return [
    "delete table inet scalia",
    "table inet scalia {",
    ...sets,
    ...edgeSet,
    "  chain forward {",
    "    type filter hook forward priority 0; policy drop;",
    "    ct state invalid drop",
    `    ip daddr ${METADATA_ADDRESS} drop`,
    ...bridgeAntispoof,
    wgAntispoof,
    "    ct state established,related accept",
    ...ingress,
    ...accepts,
    `    ip daddr ${PRIVATE_RANGES} drop`,
    "    accept",
    "  }",
    "}",
    "",
  ].join("\n");
};

// nftables ruleset for one VM (ADR-023). Applied atomically by the agent with `nft -f`.
// Same-pair traffic is accepted before the private-range drops, because replicas live inside 10.0.0.0/8.
export type PairSet = { readonly name: string; readonly addresses: ReadonlyArray<string> };

const SET_NAME = /^[a-z0-9_]{1,48}$/;
const ADDRESS = /^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/;

export const renderNftables = (pairs: ReadonlyArray<PairSet>): string => {
  const sets = pairs.map((pair) => {
    if (!SET_NAME.test(pair.name)) throw new Error(`invalid set name "${pair.name}"`);
    for (const address of pair.addresses)
      if (!ADDRESS.test(address)) throw new Error(`invalid address "${address}"`);
    return `  set ${pair.name} {\n    type ipv4_addr\n    elements = { ${pair.addresses.join(", ")} }\n  }`;
  });
  const accepts = pairs.map((pair) => `    ip saddr @${pair.name} ip daddr @${pair.name} accept`);
  return [
    "table inet scalia",
    "delete table inet scalia",
    "table inet scalia {",
    ...sets,
    "  chain forward {",
    "    type filter hook forward priority 0; policy drop;",
    "    ct state established,related accept",
    ...accepts,
    "    ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, 169.254.0.0/16 } drop",
    "    accept",
    "  }",
    "}",
    "",
  ].join("\n");
};

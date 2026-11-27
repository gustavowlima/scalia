// WireGuard config without private keys (ADR-023). The private key is written by the agent
// into a tmpfs file at apply time, never stored in this text or in the database.
export type WgPeer = {
  readonly publicKey: string;
  readonly endpoint: string;
  readonly wgIp: string;
  readonly vmBlock: string;
};

const KEY = /^[A-Za-z0-9+/]{43}=$/;
const ENDPOINT = /^[A-Za-z0-9.:-]+:\d{1,5}$/;

export const renderWireguardPeers = (
  self: { readonly wgIp: string; readonly listenPort: number },
  peers: ReadonlyArray<WgPeer>,
): string => {
  const lines = [
    "[Interface]",
    `Address = ${self.wgIp}/32`,
    `ListenPort = ${self.listenPort}`,
    "MTU = 1420",
  ];
  for (const peer of peers) {
    if (!KEY.test(peer.publicKey)) throw new Error(`invalid public key for peer ${peer.wgIp}`);
    if (!ENDPOINT.test(peer.endpoint)) throw new Error(`invalid endpoint for peer ${peer.wgIp}`);
    lines.push(
      "",
      "[Peer]",
      `PublicKey = ${peer.publicKey}`,
      `Endpoint = ${peer.endpoint}`,
      `AllowedIPs = ${peer.wgIp}/32, ${peer.vmBlock}`,
      "PersistentKeepalive = 25",
    );
  }
  return `${lines.join("\n")}\n`;
};

import { expect, test } from "bun:test";
import { pairSubnet, replicaIp, vmBlock, vmWgIp } from "@/network/ipam";
import { renderNftables } from "@/network/policy";
import { renderWireguardPeers } from "@/network/wireguard";

test("address plan follows ADR-023", () => {
  expect(vmWgIp(11)).toEqual({ ok: true, value: "10.200.0.11" });
  expect(vmBlock(0)).toEqual({ ok: true, value: "10.96.0.0/22" });
  expect(vmBlock(1)).toEqual({ ok: true, value: "10.96.4.0/22" });
  expect(pairSubnet(0, 1)).toEqual({ ok: true, value: "10.96.0.32/27" });
  expect(replicaIp("10.96.0.32/27", 2)).toEqual({ ok: true, value: "10.96.0.34" });
  expect(replicaIp("10.96.0.32/27", 32).ok).toBe(false);
  expect(vmBlock(1024).ok).toBe(false);
});

test("wireguard config carries no private key and limits AllowedIPs", () => {
  const key = `${"A".repeat(43)}=`;
  const text = renderWireguardPeers({ wgIp: "10.200.0.11", listenPort: 51820 }, [
    {
      publicKey: key,
      endpoint: "198.51.100.7:51820",
      wgIp: "10.200.0.12",
      vmBlock: "10.96.4.0/22",
    },
  ]);
  expect(text).toContain("MTU = 1420");
  expect(text).toContain("AllowedIPs = 10.200.0.12/32, 10.96.4.0/22");
  expect(text).not.toContain("PrivateKey");
  expect(() =>
    renderWireguardPeers({ wgIp: "10.200.0.11", listenPort: 51820 }, [
      { publicKey: "bad", endpoint: "x:1", wgIp: "10.200.0.12", vmBlock: "10.96.4.0/22" },
    ]),
  ).toThrow();
});

test("nftables drops by default and accepts same-pair traffic before private drops", () => {
  const text = renderNftables([
    { name: "prod_app", bridge: "scalia-0a1b2c3d", addresses: ["10.96.0.34", "10.96.0.35"] },
  ]);
  expect(text).toContain("policy drop");
  expect(text.indexOf("accept")).toBeLessThan(text.indexOf("169.254.0.0/16 } drop"));
  expect(() =>
    renderNftables([{ name: "x; flush", bridge: "scalia-0a1b2c3d", addresses: [] }]),
  ).toThrow();
});

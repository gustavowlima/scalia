import { expect, test } from "bun:test";
import { Effect } from "effect";
import { NetAddress } from "effect/net";
import { DatagramSocket } from "effect/socket";
import type { AddressSets } from "@/net/dns";
import { ANSWER_TTL_SECONDS, answerQuery, serveDns } from "@/net/dns";

const sets: AddressSets = {
  "shop.prod": [
    { service: "web", ip: "10.96.1.5", healthy: true },
    { service: "web", ip: "10.96.9.7", healthy: false },
    { service: "api", ip: "10.96.1.6", healthy: true },
  ],
  "blog.prod": [{ service: "web", ip: "10.96.4.2", healthy: true }],
};

// A standard query: one question, recursion desired, no compression.
const query = (name: string, qtype = 1, id = 0x1234): Uint8Array => {
  const labels = name
    .split(".")
    .flatMap((label) => [label.length, ...new TextEncoder().encode(label)]);
  const bytes = new Uint8Array([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, ...labels, 0, 0, qtype, 0, 1]);
  new DataView(bytes.buffer).setUint16(0, id);
  bytes[2] = 0x01; // RD
  return bytes;
};

const rcodeOf = (reply: Uint8Array): number => (reply[3] ?? 0) & 0x0f;
const answerCount = (reply: Uint8Array): number => new DataView(reply.buffer).getUint16(6);

// The A record bytes start after the 12-byte header and the question (name + 4 bytes).
const addressesOf = (reply: Uint8Array): string[] => {
  const view = new DataView(reply.buffer, reply.byteOffset, reply.byteLength);
  const questionEnd = reply.indexOf(0, 12) + 5;
  const out: string[] = [];
  let offset = questionEnd;
  for (let i = 0; i < answerCount(reply); i++) {
    expect(view.getUint16(offset)).toBe(0xc00c);
    expect(view.getUint32(offset + 6)).toBe(ANSWER_TTL_SECONDS);
    out.push([...reply.subarray(offset + 12, offset + 16)].join("."));
    offset += 16;
  }
  return out;
};

test("a source in the name's set gets the healthy replicas of the service as A records", () => {
  const reply = answerQuery(query("web.prod.shop.internal"), "10.96.1.6", sets);
  expect(reply).toBeDefined();
  const bytes = reply as Uint8Array;
  expect(new DataView(bytes.buffer).getUint16(0)).toBe(0x1234);
  expect(rcodeOf(bytes)).toBe(0);
  expect(addressesOf(bytes)).toEqual(["10.96.1.5"]);
});

test("a source outside the set gets NXDOMAIN, and a name of another project reveals nothing", () => {
  const otherProject = answerQuery(
    query("web.prod.blog.internal"),
    "10.96.1.6",
    sets,
  ) as Uint8Array;
  expect(rcodeOf(otherProject)).toBe(3);
  expect(answerCount(otherProject)).toBe(0);
  const unknownSource = answerQuery(
    query("web.prod.shop.internal"),
    "10.96.4.2",
    sets,
  ) as Uint8Array;
  expect(rcodeOf(unknownSource)).toBe(3);
  expect(answerCount(unknownSource)).toBe(0);
});

test("a name that is not internal is refused, a malformed question gets FORMERR, a short datagram gets no reply", () => {
  expect(rcodeOf(answerQuery(query("example.com"), "10.96.1.5", sets) as Uint8Array)).toBe(5);
  const broken = new Uint8Array(query("web.prod.shop.internal"));
  broken[5] = 2; // qdcount 2: not one question
  const formerr = answerQuery(broken, "10.96.1.5", sets) as Uint8Array;
  expect(rcodeOf(formerr)).toBe(1);
  expect(answerQuery(new Uint8Array(4), "10.96.1.5", sets)).toBeUndefined();
});

test("AAAA for an existing name is NODATA: no error, no records", () => {
  const reply = answerQuery(query("web.prod.shop.internal", 28), "10.96.1.6", sets) as Uint8Array;
  expect(rcodeOf(reply)).toBe(0);
  expect(answerCount(reply)).toBe(0);
});

test("serveDns answers each query from the current sets and replies to the sender", async () => {
  const sent: Array<{ payload: Uint8Array; to: unknown }> = [];
  const sender = NetAddress.inetAddressFromIpStringUnsafe("10.96.1.6", 40000);
  let pulls = 0;
  const socket = DatagramSocket.make({
    reader: Effect.succeed({
      pull: Effect.suspend(() => {
        pulls++;
        return pulls === 1
          ? Effect.succeed([{ payload: query("web.prod.shop.internal"), address: sender }])
          : Effect.never;
      }),
      address: sender,
      dropped: () => 0,
      joinMulticast: () => Effect.void,
    }),
    writer: Effect.succeed({
      write: (datagram) =>
        Effect.sync(() => {
          sent.push({ payload: datagram.payload as Uint8Array, to: datagram.address });
        }),
      writeAll: () => Effect.void,
    }),
  });
  await Effect.runPromise(
    serveDns(() => sets).pipe(
      Effect.provideService(DatagramSocket.DatagramSocket, socket),
      Effect.timeoutOption("200 millis"),
    ),
  );
  expect(sent.length).toBe(1);
  expect(addressesOf(sent[0]?.payload as Uint8Array)).toEqual(["10.96.1.5"]);
  expect(sent[0]?.to).toBeDefined();
});

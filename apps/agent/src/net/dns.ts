// Internal DNS for the agent (T051, RF-35, FR-023, ADR-023). The resolver is pure: plain objects in, plain objects out.
// A name answers only for a source inside the same address set ("project.environment"). Any other source gets
// NXDOMAIN, never REFUSED, so the existence of another project is not revealed and its addresses are never returned.
// The wire part (DNS messages over UDP) is at the end of the file and runs on the DatagramSocket service.

import { BunDatagramSocket } from "@effect/platform-bun";
import { Effect } from "effect";
import { NetAddress } from "effect/net";
import { DatagramSocket } from "effect/socket";

export type Replica = {
  readonly service: string;
  readonly ip: string;
  readonly healthy: boolean;
};

export type AddressSets = Readonly<Record<string, ReadonlyArray<Replica>>>;

export type ParsedName = {
  readonly service: string;
  readonly environment: string;
  readonly project: string;
};

export type NameRefusal = {
  readonly kind: "invalid_name";
  readonly cause: string;
  readonly fix: string;
};

export type ParseResult =
  | { readonly ok: true; readonly value: ParsedName }
  | { readonly ok: false; readonly error: NameRefusal };

export type DnsAnswer =
  | { readonly kind: "answer"; readonly ips: ReadonlyArray<string> }
  | { readonly kind: "nxdomain" }
  | { readonly kind: "unhandled" };

const SUFFIX = ".internal";
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const normalize = (name: string): string => name.toLowerCase().replace(/\.$/, "");

const refuse = (cause: string, fix: string): ParseResult => ({
  ok: false,
  error: { kind: "invalid_name", cause, fix },
});

// Names are <service>.<environment>.<project>.internal. The project is part of the name because
// the address set is "project.environment": without it the set, and so the answer, is unknown.
export const parseInternalName = (name: string): ParseResult => {
  const labels = normalize(name).split(".");
  if (labels.length !== 4 || labels[3] !== "internal")
    return refuse(
      `name "${name}" does not have exactly <service>.<environment>.<project>.internal`,
      "query <service>.<environment>.<project>.internal with no extra labels",
    );
  const [service, environment, project] = labels;
  for (const label of [service, environment, project]) {
    if (!LABEL.test(label ?? ""))
      return refuse(
        `label "${label}" is not a valid DNS label`,
        "use lowercase letters, digits and hyphens, not starting or ending with a hyphen",
      );
  }
  return {
    ok: true,
    value: { service: service ?? "", environment: environment ?? "", project: project ?? "" },
  };
};

const sourceBelongsTo = (replicas: ReadonlyArray<Replica>, sourceIp: string): boolean =>
  replicas.some((replica) => replica.ip === sourceIp);

// Answers A records for the healthy replicas of the service, only for a source in the name's set.
// A malformed internal name is NXDOMAIN too: it reveals nothing about any set.
export const resolve = (query: {
  readonly name: string;
  readonly sourceIp: string;
  readonly sets: AddressSets;
}): DnsAnswer => {
  if (!normalize(query.name).endsWith(SUFFIX)) return { kind: "unhandled" };
  const parsed = parseInternalName(query.name);
  if (!parsed.ok) return { kind: "nxdomain" };
  const { service, environment, project } = parsed.value;
  const replicas = query.sets[`${project}.${environment}`] ?? [];
  if (!sourceBelongsTo(replicas, query.sourceIp)) return { kind: "nxdomain" };
  const serviceReplicas = replicas.filter((replica) => replica.service === service);
  if (serviceReplicas.length === 0) return { kind: "nxdomain" };
  return {
    kind: "answer",
    ips: serviceReplicas.filter((replica) => replica.healthy).map((replica) => replica.ip),
  };
};

// ---- Wire: RFC 1035 messages, UDP. One question per query; answers are A records only. ----

// Short on purpose: replicas come and go, and clients that cache for long would keep dead addresses (ADR-023).
export const ANSWER_TTL_SECONDS = 5;

const HEADER_BYTES = 12;
const TYPE_A = 1;
const CLASS_IN = 1;
const RCODE = { formerr: 1, nxdomain: 3, notimp: 4, refused: 5 } as const;
const FLAG_QR = 0x8000;
const FLAG_AA = 0x0400;
const FLAG_RD = 0x0100;

type Question = {
  readonly id: number;
  readonly flags: number;
  readonly name: string;
  readonly qtype: number;
  readonly qclass: number;
  readonly questionBytes: Uint8Array;
};

// Parses the one question. Compression pointers in the question are refused: a query never needs them, and
// following them would let a message point outside itself.
const parseQuestion = (payload: Uint8Array): Question | undefined => {
  if (payload.byteLength < HEADER_BYTES) return undefined;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const id = view.getUint16(0);
  const flags = view.getUint16(2);
  const qdcount = view.getUint16(4);
  if (qdcount !== 1) return undefined;
  const labels: string[] = [];
  let offset = HEADER_BYTES;
  for (;;) {
    if (offset >= payload.byteLength) return undefined;
    const length = payload[offset] ?? 0;
    if ((length & 0xc0) !== 0) return undefined;
    offset += 1;
    if (length === 0) break;
    if (offset + length > payload.byteLength) return undefined;
    labels.push(new TextDecoder("latin1").decode(payload.subarray(offset, offset + length)));
    offset += length;
  }
  if (offset + 4 > payload.byteLength) return undefined;
  const qtype = view.getUint16(offset);
  const qclass = view.getUint16(offset + 2);
  const end = offset + 4;
  return {
    id,
    flags,
    name: labels.join(".").toLowerCase(),
    qtype,
    qclass,
    questionBytes: payload.slice(HEADER_BYTES, end),
  };
};

// The 12-byte header. qdcount is 0 only for a FORMERR reply, which echoes no question.
const header = (id: number, flags: number, qdcount: number, ancount: number): Uint8Array => {
  const bytes = new Uint8Array(HEADER_BYTES);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, id);
  view.setUint16(2, flags);
  view.setUint16(4, qdcount);
  view.setUint16(6, ancount);
  return bytes;
};

const aRecord = (ip: string): Uint8Array | undefined => {
  const parsed = NetAddress.ipv4FromString(ip);
  if (parsed._tag === "Failure") return undefined;
  const octets = NetAddress.ipv4ToOctets(parsed.success);
  const record = new Uint8Array(16);
  const view = new DataView(record.buffer);
  view.setUint16(0, 0xc00c); // name: pointer to the question at offset 12
  view.setUint16(2, TYPE_A);
  view.setUint16(4, CLASS_IN);
  view.setUint32(6, ANSWER_TTL_SECONDS);
  view.setUint16(10, 4);
  record.set(octets, 12);
  return record;
};

const concat = (parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
};

const reply = (query: Question, rcode: number, records: ReadonlyArray<Uint8Array>): Uint8Array => {
  const opcode = query.flags & 0x7800;
  const flags = FLAG_QR | FLAG_AA | opcode | (query.flags & FLAG_RD) | rcode;
  return concat([header(query.id, flags, 1, records.length), query.questionBytes, ...records]);
};

// Pure: the reply bytes for one query, or undefined when the datagram is too short to answer at all.
export const answerQuery = (
  payload: Uint8Array,
  sourceIp: string,
  sets: AddressSets,
): Uint8Array | undefined => {
  const question = parseQuestion(payload);
  if (!question) {
    // Too short for a header: nothing to answer. A header with a broken question gets FORMERR.
    if (payload.byteLength < HEADER_BYTES) return undefined;
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    return header(view.getUint16(0), FLAG_QR | RCODE.formerr, 0, 0);
  }
  if ((question.flags & 0x7800) !== 0) return reply(question, RCODE.notimp, []);
  const answer = resolve({ name: question.name, sourceIp, sets });
  if (answer.kind === "unhandled") return reply(question, RCODE.refused, []);
  if (answer.kind === "nxdomain") return reply(question, RCODE.nxdomain, []);
  // A name that exists but has no A record for this query (AAAA, or no healthy replica) is NODATA: NOERROR, no records.
  if (question.qtype !== TYPE_A || question.qclass !== CLASS_IN) return reply(question, 0, []);
  const records = answer.ips.flatMap((ip) => {
    const record = aRecord(ip);
    return record ? [record] : [];
  });
  return reply(question, 0, records);
};

// The DNS server: reads queries from the socket and answers each one from `sets()`, read per query so a
// new address set takes effect at once. Replies go back to the sender's address. Runs until the socket fails.
export const serveDns = (
  sets: () => AddressSets,
): Effect.Effect<never, DatagramSocket.DatagramSocketError, DatagramSocket.DatagramSocket> =>
  Effect.scoped(
    Effect.gen(function* () {
      const socket = yield* DatagramSocket.DatagramSocket;
      const reader = yield* socket.reader;
      const writer = yield* socket.writer;
      return yield* Effect.forever(
        Effect.gen(function* () {
          const batch = yield* reader.pull;
          yield* Effect.forEach(batch, (datagram) => {
            const answer = answerQuery(datagram.payload, sourceIpOf(datagram.address), sets());
            // A failed send drops that one reply; the client retries. It must not stop the server.
            return answer
              ? writer.write({ payload: answer, address: datagram }).pipe(Effect.ignore)
              : Effect.void;
          });
        }),
      );
    }),
  );

// Dotted IPv4 text of the sender; IPv6 senders have no address in any set, so they get the empty string.
const sourceIpOf = (address: NetAddress.InetAddress): string =>
  address._tag === "InetAddressV4" ? NetAddress.ipv4ToOctets(address.address).join(".") : "";

// The live socket: UDP bound to one address and port (the gateway of a bridge, port 53 in production).
export const dnsSocketLayer = (bind: { readonly address: string; readonly port: number }) =>
  BunDatagramSocket.layer({ bind: { address: bind.address, port: bind.port } });

// The address sets the server answers from. The sync session replaces them whole (the panel sends the full map), and each
// query reads the current map, so a new set takes effect on the next question.
export const addressSetStore = () => {
  let current: AddressSets = {};
  return {
    current: (): AddressSets => current,
    replace: (sets: AddressSets): Effect.Effect<void> =>
      Effect.sync(() => {
        current = sets;
      }),
  };
};

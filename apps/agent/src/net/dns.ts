// Internal DNS for the agent (T051, RF-35, FR-023, ADR-023). Pure: plain objects in, plain objects
// out, no sockets and no wire format. A name answers only for a source inside the same address set
// ("project.environment"). Any other source gets NXDOMAIN, never REFUSED, so the existence of
// another project is not revealed and its addresses are never returned.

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

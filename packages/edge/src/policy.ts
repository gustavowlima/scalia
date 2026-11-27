// IP policy across scopes (ADR-033).
// deny: union of all levels. A deny at a higher level cannot be undone by a lower one.
// allow: each level that defines an allow list adds a set; a client must match every set.

export type Scope = "platform" | "organization" | "project" | "service";

export type IpRules = {
  readonly scope: Scope;
  readonly deny: ReadonlyArray<string>;
  readonly allow?: ReadonlyArray<string>;
};

export type ResolvedIpPolicy = {
  readonly deny: ReadonlyArray<string>;
  readonly allowSets: ReadonlyArray<ReadonlyArray<string>>;
};

const unique = (values: ReadonlyArray<string>): ReadonlyArray<string> => [...new Set(values)];

export const resolveIpPolicy = (levels: ReadonlyArray<IpRules>): ResolvedIpPolicy => ({
  deny: unique(levels.flatMap((level) => level.deny)),
  allowSets: levels.flatMap((level) =>
    level.allow !== undefined && level.allow.length > 0 ? [unique(level.allow)] : [],
  ),
});

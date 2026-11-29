// The image reference the import accepts (ADR-035). A tag is required: the import checks the tag's digest, so a tag that
// moved is seen. A digest may follow the tag; when it does, it must be the digest the tag resolves to.

export type ImageReference = {
  // Registry, namespace and name without the tag, for example docker.io/library/alpine.
  readonly repository: string;
  // The last path segment of the repository, for example alpine. It names the copy in the organization's registry.
  readonly name: string;
  readonly tag: string;
  readonly pinnedDigest?: string;
};

export type ReferenceResult =
  | { readonly ok: true; readonly value: ImageReference }
  | { readonly ok: false; readonly cause: string; readonly fix: string };

const TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
// One path segment of a repository: the same rule as the panel's REPO_SEGMENT (apps/api/src/registries/connection.ts).
const SEGMENT = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
// A registry host, with an optional port. It starts with a letter or digit, so it can never read as a flag.
const HOST = /^[a-z0-9][a-z0-9.-]*(?::\d{1,5})?$/;
const TAG_FIX =
  "add a tag, for example docker.io/library/alpine:3.20; a digest may follow the tag, never replace it";

// The first segment is a registry host when it has a dot or a colon, or is "localhost" (the Docker rule).
const hasHost = (segments: ReadonlyArray<string>): boolean => {
  const first = segments[0] ?? "";
  return (
    segments.length > 1 && (first.includes(".") || first.includes(":") || first === "localhost")
  );
};

// Each segment is checked on its own: a colon or an upper-case letter in a path segment is refused, not read as a tag.
const repositoryProblem = (repository: string): string | undefined => {
  const segments = repository.split("/");
  const path = hasHost(segments) ? segments.slice(1) : segments;
  if (hasHost(segments) && !HOST.test(segments[0] ?? ""))
    return `the registry host "${segments[0]}" is not a valid host`;
  if (!path.every((segment) => SEGMENT.test(segment)))
    return `the repository "${repository}" has a path segment that a registry does not accept`;
  return undefined;
};

export const parseReference = (input: string): ReferenceResult => {
  // sha256:<hex> alone is an image id. Without this check it would parse as a repository named "sha256" with a tag.
  if (DIGEST.test(input))
    return {
      ok: false,
      cause: `the reference "${input}" is an image id, not an image reference`,
      fix: "import by tag, for example docker.io/library/alpine:3.20; an image id names no repository and no tag",
    };
  const [base, digest, ...extra] = input.split("@");
  if (extra.length > 0 || base === undefined || base === "")
    return {
      ok: false,
      cause: `the reference "${input}" is not a single image reference`,
      fix: TAG_FIX,
    };
  const slash = base.lastIndexOf("/");
  const colon = base.lastIndexOf(":");
  // A colon before the last slash is a registry port (localhost:5000/alpine), not a tag.
  if (colon <= slash)
    return { ok: false, cause: `the reference "${input}" has no tag`, fix: TAG_FIX };
  const repository = base.slice(0, colon);
  const tag = base.slice(colon + 1);
  const problem = repositoryProblem(repository);
  if (problem !== undefined)
    return {
      ok: false,
      cause: problem,
      fix: "use a lowercase registry host and path segments of letters, digits, dots, dashes and underscores, for example docker.io/library/alpine",
    };
  if (!TAG.test(tag))
    return { ok: false, cause: `the tag "${tag}" is not a valid image tag`, fix: TAG_FIX };
  if (digest !== undefined && !DIGEST.test(digest))
    return {
      ok: false,
      cause: `the digest "${digest}" is not sha256 followed by 64 lowercase hex characters`,
      fix: "copy the digest from the registry, or drop it and import by tag",
    };
  const segments = repository.split("/");
  return {
    ok: true,
    value: {
      repository,
      name: segments[segments.length - 1] ?? repository,
      tag,
      ...(digest === undefined ? {} : { pinnedDigest: digest }),
    },
  };
};

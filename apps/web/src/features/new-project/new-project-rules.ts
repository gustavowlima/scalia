// Rules of the New project flow (FR-035): pure, so the screen and its tests share one answer.

// Phase 1 deploys a Docker image by digest: a tag can move under you, so `:latest` is refused (ImageNotDigest).
const DIGEST_REF = /@(sha256:[a-f0-9]{64})$/;
const SLUG = /^[a-z0-9-]{3,40}$/;

// The digest part of an image reference (`registry/name@sha256:…`), or undefined when the reference is not pinned.
export const digestOf = (image: string): string | undefined => DIGEST_REF.exec(image.trim())?.[1];

// The repository part of a pinned reference: everything before the `@digest` (spec 003, FR-001). Undefined when not pinned.
export const repositoryOf = (image: string): string | undefined => {
  const trimmed = image.trim();
  return digestOf(trimmed) === undefined ? undefined : trimmed.slice(0, trimmed.lastIndexOf("@"));
};

// The slug the name suggests until the person types their own.
export const slugFrom = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

export const isSlug = (slug: string): boolean => SLUG.test(slug);

// What still blocks Deploy. Each item is one sentence the Configure step shows (FR-035: pending items block Deploy).
export const pendingItems = (input: {
  name: string;
  slug: string;
  healthPath: string;
}): string[] => {
  const items: string[] = [];
  if (input.name.trim() === "") items.push("Name the project.");
  if (!isSlug(input.slug))
    items.push("Give the project a slug of 3 to 40 lowercase letters, digits or hyphens.");
  if (input.healthPath.trim() === "")
    items.push("The service needs a health check path before you can deploy.");
  return items;
};

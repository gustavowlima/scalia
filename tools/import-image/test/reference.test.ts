import { describe, expect, test } from "bun:test";
import { parseReference } from "@/reference";

describe("image references", () => {
  test("a tagged reference is accepted, with the repository and the name", () => {
    expect(parseReference("docker.io/library/alpine:3.20")).toEqual({
      ok: true,
      value: { repository: "docker.io/library/alpine", name: "alpine", tag: "3.20" },
    });
  });

  test("a digest after the tag is kept as the pin", () => {
    const digest = `sha256:${"c".repeat(64)}`;
    const result = parseReference(`ghcr.io/acme/app:1.2@${digest}`);
    expect(result).toMatchObject({ ok: true, value: { tag: "1.2", pinnedDigest: digest } });
  });

  test("a reference without a tag is refused, including a registry port with no tag", () => {
    expect(parseReference("docker.io/library/alpine")).toMatchObject({ ok: false });
    expect(parseReference("localhost:5000/alpine")).toMatchObject({ ok: false });
  });

  test("a digest without a tag is refused: the tag is what the import checks", () => {
    expect(parseReference(`docker.io/library/alpine@sha256:${"d".repeat(64)}`)).toMatchObject({
      ok: false,
    });
  });

  test("a malformed digest or tag is refused", () => {
    expect(parseReference("alpine:3.20@sha256:short")).toMatchObject({ ok: false });
    expect(parseReference("alpine:bad tag")).toMatchObject({ ok: false });
    expect(parseReference("Alpine:3.20")).toMatchObject({ ok: false });
  });
});

describe("the reference grammar, segment by segment", () => {
  test("a bare image id is refused with an image-id message, not parsed as a repository named sha256", () => {
    const result = parseReference(`sha256:${"f".repeat(64)}`);
    expect(result).toMatchObject({ ok: false });
    if (result.ok) throw new Error("expected a refusal");
    expect(result.cause).toContain("image id");
  });

  test("a second colon in the name is refused, not read as a tag", () => {
    expect(parseReference("docker.io/library/alpine:latest:3.20")).toMatchObject({ ok: false });
  });

  test("a registry port is a host, not a tag", () => {
    expect(parseReference("localhost:5000/alpine:3.20")).toEqual({
      ok: true,
      value: { repository: "localhost:5000/alpine", name: "alpine", tag: "3.20" },
    });
  });

  test("an upper-case or empty path segment is refused", () => {
    expect(parseReference("docker.io/Library/alpine:3.20")).toMatchObject({ ok: false });
    expect(parseReference("docker.io//alpine:3.20")).toMatchObject({ ok: false });
  });

  test("a host that starts with a dash is refused", () => {
    expect(parseReference("-evil.io/alpine:3.20")).toMatchObject({ ok: false });
  });
});

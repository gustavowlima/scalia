import { expect, test } from "bun:test";
import {
  imageRefAllowed,
  REGISTRY_KINDS,
  validateRegistryConnection,
} from "@/registries/connection";

const DIGEST = `sha256:${"a".repeat(64)}`;
const TOKEN_LIKE = `ghp_${"a".repeat(36)}`;

const accepted = (input: Parameters<typeof validateRegistryConnection>[0]) =>
  validateRegistryConnection(input).ok;

test("dockerhub without endpoint is accepted and filled with the fixed endpoint", () => {
  expect(validateRegistryConnection({ kind: "dockerhub" })).toEqual({
    ok: true,
    value: { kind: "dockerhub", endpoint: "https://docker.io", credentialSecretName: undefined },
  });
  expect(validateRegistryConnection({ kind: "ghcr" })).toMatchObject({
    ok: true,
    value: { endpoint: "https://ghcr.io" },
  });
});

test("dockerhub and ghcr refuse any other endpoint", () => {
  expect(accepted({ kind: "ghcr", endpoint: "https://registry.example.com" })).toBe(false);
  expect(accepted({ kind: "ghcr", endpoint: "https://ghcr.io/" })).toBe(true);
  expect(accepted({ kind: "dockerhub", endpoint: "https://ghcr.io" })).toBe(false);
});

test("kinds outside the ADR-035 list are refused", () => {
  expect(REGISTRY_KINDS).toEqual(["dockerhub", "ghcr", "ecr", "gcr", "acr", "harbor", "custom"]);
  expect(accepted({ kind: "quay", endpoint: "https://quay.io" })).toBe(false);
});

test("endpoints must be https, without credentials, paths or unlisted ports", () => {
  expect(accepted({ kind: "custom", endpoint: "http://registry.example.com" })).toBe(false);
  expect(accepted({ kind: "custom", endpoint: "https://user:pass@registry.example.com" })).toBe(
    false,
  );
  expect(accepted({ kind: "custom", endpoint: "https://registry.example.com/v2" })).toBe(false);
  expect(accepted({ kind: "custom", endpoint: "https://registry.example.com:8443" })).toBe(false);
  expect(accepted({ kind: "custom", endpoint: "https://registry.example.com:5000" })).toBe(true);
  expect(accepted({ kind: "custom", endpoint: "registry.example.com" })).toBe(false);
});

test("public IP literals are refused", () => {
  expect(accepted({ kind: "custom", endpoint: "https://93.184.216.34" })).toBe(false);
  expect(accepted({ kind: "harbor", endpoint: "https://[2001:db8::1]" })).toBe(false);
});

test("replica range 10.96.0.0/12 is accepted for harbor and custom only", () => {
  expect(accepted({ kind: "ghcr", endpoint: "https://10.96.4.5" })).toBe(false);
  expect(accepted({ kind: "harbor", endpoint: "https://10.96.4.5" })).toBe(true);
  expect(accepted({ kind: "custom", endpoint: "https://10.111.255.255:5000" })).toBe(true);
  expect(accepted({ kind: "custom", endpoint: "https://10.112.0.1" })).toBe(false);
});

test("metadata and other private or link-local addresses are refused for every kind", () => {
  for (const kind of REGISTRY_KINDS)
    expect(accepted({ kind, endpoint: "https://169.254.169.254" })).toBe(false);
  for (const endpoint of [
    "https://172.16.0.1",
    "https://192.168.1.1",
    "https://127.0.0.1",
    "https://10.0.0.1",
  ])
    expect(accepted({ kind: "harbor", endpoint })).toBe(false);
});

test("raw token-looking credentials are refused and secret names pass", () => {
  expect(accepted({ kind: "ghcr", credentialSecretName: TOKEN_LIKE })).toBe(false);
  expect(accepted({ kind: "ghcr", credentialSecretName: `AKIA${"A".repeat(16)}` })).toBe(false);
  expect(accepted({ kind: "ghcr", credentialSecretName: "Bearer abc" })).toBe(false);
  expect(accepted({ kind: "ghcr", credentialSecretName: "a".repeat(41) })).toBe(false);
  expect(accepted({ kind: "ghcr", credentialSecretName: "hunter2" })).toBe(false);
  expect(accepted({ kind: "ghcr", credentialSecretName: "GITHUB_TOKEN" })).toBe(true);
});

test("imageRefAllowed refuses tags and accepts a digest pin of the same registry", () => {
  const connection = validateRegistryConnection({
    kind: "harbor",
    endpoint: "https://harbor.example.com",
  });
  if (!connection.ok) throw new Error("fixture connection must be valid");
  const { value } = connection;

  expect(imageRefAllowed(`harbor.example.com/team/app:1.2`, value).ok).toBe(false);
  expect(imageRefAllowed(`harbor.example.com/team/app:1.2@${DIGEST}`, value).ok).toBe(false);
  expect(imageRefAllowed(`harbor.example.com/team/app@${DIGEST}`, value)).toEqual({
    ok: true,
    value: { repository: "team/app", digest: "a".repeat(64) },
  });
  expect(imageRefAllowed(`other.example.com/team/app@${DIGEST}`, value).ok).toBe(false);
});

# secrets
keywords: secrets, secret, kek, dek, envelope, reveal, mfa, pki, certificate, delivery
status: active
updated: 2026-11-27

## current

- Envelope encryption with AES-256-GCM in `apps/api/src/crypto/envelope.ts`. A DEK is wrapped by a KEK that the caller supplies (`wrapDek`, `unwrapDek`). How the KEK is sealed (TPM, systemd-creds) is infrastructure and is not in the code (ADR-019).
- Versions in `apps/api/src/secrets/versions.ts`: each version is a sealed snapshot. AAD binds scope, name and version (`versionAad`). Operations are `createSecretVersion` and `readSecretValue`; `deleteSecret` only marks the record deleted.
- Reveal in `apps/api/src/secrets/policy.ts` (`canRevealSecret`): the role needs `reveal-secret`, and a recorded MFA must be at most 15 minutes old (`REVEAL_MFA_WINDOW_MS`). The function returns data and writes nothing; the caller writes the audit.
- Delivery to a VM in `apps/api/src/secrets/deliver.ts` (`deliverToVm`, `openDelivery`): a fresh ephemeral P-256 key per delivery, HKDF-SHA256, AES-GCM sealing.
- A release pins secret version numbers; only heads in the release's own environment count (`apps/api/src/secrets/release.ts`).
- Agent certificates in `apps/api/src/pki/ca.ts` last 24 h (`AGENT_CERT_HOURS`). The agent keeps its private key; the panel receives only the public key from the CSR (ADR-022).
- Not in code yet: systemd-creds sealing, external secret managers (ADR-019), the image signing key (ADR-008, ADR-022).

## avoid

- Do not store a secret value in plain text in the database or in logs.
- Do not update a secret version in place; create a new version (`versions.ts`).
- Do not keep the KEK in an environment variable (ADR-019 rejects this).
- Do not keep the image signing key on the panel (ADR-022).
- Exact-match redaction skips values shorter than 6 characters (`REDACTION_MIN_LENGTH` in `deliver.ts`); do not rely on it for short secrets.

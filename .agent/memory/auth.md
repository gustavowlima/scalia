# auth
keywords: auth, login, session, better-auth, 2fa, device, api-key
status: active
updated: 2026-11-27

## current

- Identity is Better Auth 1.7.28 (ADR-036). `createAuth` in `apps/api/src/auth/index.ts` enables `deviceAuthorization` (verification URI `/device`), `bearer`, `twoFactor`, `organization` with dynamic access control, and `apiKey`.
- Organization roles are declared in `apps/api/src/auth/access.ts`, built on Better Auth's default owner and admin access sets.
- The auth database uses the Drizzle adapter; `makeAuthDb` in `apps/api/src/auth/index.ts` takes the URL as a parameter.
- Better Auth says who the user is. Whether an action is allowed is decided by `apps/api/src/authz/procedures.ts` (ADR-036).

## avoid

- Do not authorize from the Better Auth role alone; the decision stays in authz (ADR-036).
- Do not store API keys in clear text; ADR-036 requires hash storage and mandatory expiry.

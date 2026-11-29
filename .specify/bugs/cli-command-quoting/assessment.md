# Bug Assessment: `scalia service create --command` cannot pass an argument that holds a space

- **Slug**: cli-command-quoting
- **Created**: 2026-11-29
- **Source**: phase gate T089 (the test app runs `sh -c "<loop with spaces>"`)
- **Verdict**: valid
- **Severity**: low (a workaround exists for simple commands; compound ones are impossible)

## Symptom

`apps/cli/src/commands/deploy.ts` splits `--command` on whitespace, so `--command "sh -c 'echo a b'"` becomes five arguments,
quotes included. The contract takes an argument list, so the panel would run what the operator typed if the CLI split it as a
shell does. Expected: single and double quotes group words; an unclosed quote is refused with cause and fix.

## Proposed Remediation

**Preferred**: a `commandWords` parser in `apps/cli/src/commands/validate.ts` (single quotes literal, double quotes with `\"` and
`\\`, a backslash outside quotes escapes the next character); `service create` uses it.

**Tests to add**: plain words, quoted words with spaces, escapes, an unclosed quote refused.

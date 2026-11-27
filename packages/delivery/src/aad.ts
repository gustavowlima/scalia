// AAD binds a sealed value to its scope, name and version, so a ciphertext cannot be moved to
// another secret or version without failing authentication. The API seals and opens versions
// with this rule; the delivery protocol opens them with the same rule.
export const versionAad = (binding: string, version: number): string => `${binding}#v${version}`;

// Screen events may be logged, but never a secret value, a token or a credential (FR-007).
const SENSITIVE = /secret|token|password|credential|authorization|cookie|value|code/i;

export const redact = (data: unknown): unknown => {
  if (Array.isArray(data)) return data.map(redact);
  if (data === null || typeof data !== "object") return data;
  return Object.fromEntries(
    Object.entries(data).map(([k, v]) => [k, SENSITIVE.test(k) ? "[redacted]" : redact(v)]),
  );
};

export const logEvent = (name: string, data: Record<string, unknown> = {}): void => {
  // biome-ignore lint/suspicious/noConsole: the browser console is the only sink for screen events today.
  console.info(`[scalia] ${name}`, redact(data));
};

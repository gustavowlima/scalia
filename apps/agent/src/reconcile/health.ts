// Health status from probe samples (T041). Pure: the caller passes `now` from its clock, so tests control time.

export type HealthSample = { readonly at: number; readonly ok: boolean };

export type HealthPolicy = { readonly threshold: number; readonly windowMs: number };

export type HealthStatus = "healthy" | "unhealthy" | "unknown";

// The last `threshold` samples inside the window decide the status: all ok is healthy, all failed is
// unhealthy, anything else (too few samples or mixed results) is unknown.
export const healthStatus = (
  samples: ReadonlyArray<HealthSample>,
  policy: HealthPolicy,
  now: number,
): HealthStatus => {
  if (!Number.isInteger(policy.threshold) || policy.threshold < 1)
    throw new Error(
      `threshold ${policy.threshold} is not a whole number of at least 1. Fix: pass the number of consecutive samples to judge by`,
    );
  if (!(policy.windowMs > 0))
    throw new Error(
      `windowMs ${policy.windowMs} is not positive. Fix: pass the window length in milliseconds`,
    );
  const recent = samples
    .filter((sample) => sample.at <= now && sample.at >= now - policy.windowMs)
    .sort((a, b) => a.at - b.at);
  if (recent.length < policy.threshold) return "unknown";
  const last = recent.slice(-policy.threshold);
  if (last.every((sample) => sample.ok)) return "healthy";
  if (last.every((sample) => !sample.ok)) return "unhealthy";
  return "unknown";
};

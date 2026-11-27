import { Effect } from "effect";
import { PlatError } from "@/client";

// Digest references only: a tag such as :latest can move under the same name, a digest cannot.
const digestReference = /^[A-Za-z0-9][A-Za-z0-9._/:-]*@sha256:[a-f0-9]{64}$/;

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export const refusal = (message: string, cause: unknown, fix: string) =>
  new PlatError({ message, cause, fix });

export const requireDigest = (image: string) =>
  digestReference.test(image)
    ? Effect.succeed(image)
    : Effect.fail(
        refusal(
          "Refusing to deploy: the image is not a sha256 digest reference",
          `Got "${image}". Tags such as :latest can change under the same name.`,
          "Pass the immutable digest, for example registry.example/app@sha256:<64 hex characters>.",
        ),
      );

export const requireIsoTime = (flag: string, value: string) =>
  ISO_TIME.test(value) && !Number.isNaN(Date.parse(value))
    ? Effect.succeed(value)
    : Effect.fail(
        refusal(
          `Refusing to continue: ${flag} is not an ISO 8601 timestamp`,
          `Got "${value}".`,
          `Pass ${flag} as a full timestamp, for example 2026-11-27T10:00:00Z.`,
        ),
      );

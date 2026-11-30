import { Effect, Predicate, Stream } from "effect";

// A procedure that dies (an unexpected throw, a driver or database error, a rejected promise) must not put its raw text on
// the wire: the message can carry SQL, a host name or a key fragment. The caller gets the error's class name and this fixed
// text. The raw defect goes to the panel's server log only (Effect.logError), never to the response.
export const UNEXPECTED_CAUSE = "The panel could not complete the request. Its log has the detail.";
export const UNEXPECTED_FIX = "Try again. If it keeps happening, check the panel log.";

// A class name is an identifier. Any other name is replaced, so the name cannot carry text either.
const CLASS_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

const fixedDefect = (defect: unknown) => ({
  name: Predicate.isError(defect) && CLASS_NAME.test(defect.name) ? defect.name : "Error",
  cause: UNEXPECTED_CAUSE,
  fix: UNEXPECTED_FIX,
});

const onDefect = (tag: string) => (defect: unknown) =>
  Effect.logError(`panel procedure ${tag} died`, defect).pipe(
    Effect.andThen(Effect.die(fixedDefect(defect))),
  );

// Typed failures, refusals and interruptions are not defects, so catchDefect and Stream.catchDefect leave them unchanged.
// A handler returns an Effect or a Stream; any other value is returned as it is.
const guard = (tag: string, result: unknown): unknown => {
  if (Effect.isEffect(result)) return Effect.catchDefect(result, onDefect(tag));
  if (Stream.isStream(result))
    return Stream.catchDefect(result, (defect) => Stream.fromEffect(onDefect(tag)(defect)));
  return result;
};

// Wraps every handler of a procedure group, so no defect of any procedure reaches the response unsanitized.
// Invariant: the keys of `handlers` are the procedure tags, and each value takes the request and returns an Effect or a Stream.
export const guardDefects = <H extends Record<string, (...args: Array<never>) => unknown>>(
  handlers: H,
): H =>
  Object.fromEntries(
    Object.entries(handlers).map(([tag, handler]) => [
      tag,
      (...args: Array<never>) => guard(tag, handler(...args)),
    ]),
  ) as H; // Cast: the keys and the call shape are kept; only the returned Effect or Stream is rewrapped.

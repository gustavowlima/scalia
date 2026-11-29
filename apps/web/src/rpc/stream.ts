import { Duration, Effect, Schedule, Stream } from "effect";
import { refusalOf, toUiError } from "@/rpc/errors";

// A refusal the panel or the browser guard gave: the same request is refused again, so it must not be retried.
// Anything else (no answer, a dropped socket, a socket that never opened) is a connection problem and reopens.
const REFUSED_TAGS = new Set(["Unauthenticated", "BrowserGuard"]);
export const isTransient = (error: unknown): boolean =>
  refusalOf(error) === undefined && !REFUSED_TAGS.has(toUiError(error).tag);

// A dropped connection fails the stream; this re-opens it from the last item received, so nothing is lost and
// nothing repeats (FR-014). `open` gets the last item and must ask the server for what comes after it.
// A transient failure reconnects; a refusal ends the stream and is delivered to the caller's error path.
export const resumable = <A, E, R>(
  open: (last: A | undefined) => Stream.Stream<A, E, R>,
  options: { readonly onReconnecting?: () => void; readonly onLive?: () => void } = {},
): Stream.Stream<A, E, R> => {
  let last: A | undefined;
  let reconnecting = false;
  return Stream.suspend(() => open(last)).pipe(
    // mapArray, not tap: a tap runs an Effect step per item, which at 1,000 lines per second was most of the screen's
    // cost. The bookkeeping is synchronous, so it runs once per item inside the chunk, with no fiber per item.
    Stream.mapArray((items) => {
      for (const item of items) {
        last = item;
        if (reconnecting) {
          reconnecting = false;
          options.onLive?.();
        }
      }
      return items;
    }),
    Stream.tapError((error) =>
      Effect.sync(() => {
        if (!isTransient(error)) return;
        reconnecting = true;
        options.onReconnecting?.();
      }),
    ),
    // ponytail: retries transient failures forever (capped at 5 s between tries); the screen shows "reconnecting".
    Stream.retry(
      Schedule.min([
        Schedule.exponential(Duration.millis(200)),
        Schedule.spaced(Duration.seconds(5)),
      ]).pipe(Schedule.while(({ input }) => isTransient(input))),
    ),
  );
};

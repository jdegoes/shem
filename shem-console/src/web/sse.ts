/**
 * The page's live views over the backend's server-sent streams (ticket 191; feeds.ts): a `ShemClient`'s `events`
 * read from `/connections/<name>/events` with the browser's `EventSource`, which reconnects on its own and sends
 * `Last-Event-ID`, so a dropped stream resumes from its last event. A `gap` (what it missed is no longer kept) is
 * passed over; a `shem-error` fails the stream with the error the backend met; a stream the browser gives up on
 * (closed, not reconnecting) fails it unreachable. While the backend asks Shem's stream again (ticket 559) it sends
 * `reconnecting` (with why) and `resumed` (with the gap), which the page's hooks write to the connection Atom.
 */
import { Cause, Effect, Queue, Schema, Stream } from "effect"
import type { Gap, StreamHooks } from "../core/client.ts"
import { copy } from "../core/copy.ts"
import { type EventScope, ShemError, ShemEvent } from "../core/domain.ts"

const decode = Schema.decodeUnknownSync(ShemEvent)

/** The stream's address for a scope: the feed's path with `actor` and `key`. */
export const eventsUrl = (path: string, scope: EventScope): string => {
  const q = new URLSearchParams()
  if (scope.actor !== undefined) q.set("actor", scope.actor)
  if (scope.key !== undefined) q.set("key", scope.key)
  const query = q.toString()
  return query === "" ? path : `${path}?${query}`
}

/** `events` over `EventSource` at `path` (the tab's session's `events`). */
export const sseEvents = (path: string, hooks: StreamHooks = {}) => (scope: EventScope, since?: number): Stream.Stream<ShemEvent, ShemError> =>
  Stream.callback<ShemEvent, ShemError>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const source = new EventSource(eventsUrl(path, scope))
        const fail = (e: ShemError) => { source.close(); Queue.failCauseUnsafe(queue, Cause.fail(e)) }
        // (answered: the stream is served here, though nothing has arrived on it yet, ticket 195)
        // (a spent stream asked again (`following`, ticket 575) is heard again on open: the gap from its loss named)
        source.onopen = () => since === undefined ? hooks.opened?.() : hooks.resumed?.({ from: since, to: Date.now() })
        source.onmessage = (m: MessageEvent<string>) => {
          try { Queue.offerUnsafe(queue, decode(JSON.parse(m.data))) } catch (e) {
            fail(new ShemError({ kind: "bad-answer", status: 200, message: copy.client.notAnEvent(String(e).split("\n")[0]!) }))
          }
        }
        source.addEventListener("reconnecting", (m) => {
          let said: { message?: string } = {}
          try { said = JSON.parse((m as MessageEvent<string>).data) } catch { /* no reason given */ }
          hooks.reconnecting?.(said.message ?? copy.client.streamEnded)
        })
        source.addEventListener("resumed", (m) => {
          try {
            const gap = JSON.parse((m as MessageEvent<string>).data) as Gap
            if (typeof gap.from === "number" && typeof gap.to === "number") hooks.resumed?.({ from: gap.from, to: gap.to })
          } catch { /* a gap it cannot read is not named */ }
        })
        source.addEventListener("shem-error", (m) => {
          let said: { kind?: ShemError["kind"]; status?: number | null; message?: string } = {}
          try { said = JSON.parse((m as MessageEvent<string>).data) } catch { /* the fields below */ }
          fail(new ShemError({ kind: said.kind ?? "unreachable", status: said.status ?? null, message: said.message ?? copy.client.streamEnded }))
        })
        source.onerror = () => {
          // (dropped: EventSource reconnects itself, from its last id; closed: it gave up)
          if (source.readyState === EventSource.CLOSED) fail(new ShemError({ kind: "unreachable", status: null, message: copy.client.streamLost(path) }))
        }
        return source
      }),
      (source) => Effect.sync(() => source.close())
    ))

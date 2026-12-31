/**
 * Server-sent streams for the live views (ticket 191): the web backend's `/connections/<name>/events`, Shem's
 * `GET /?events` (NDJSON) as `text/event-stream`, one event per Shem event, each with an id.
 *
 * - **One upstream per scope.** A feed is one upstream events stream for a connection and a scope (all, a type, an
 *   actor), shared by every tab that follows it, with its last `ring` events kept. It outlives its last reader by
 *   `idleMs`, so a reader that drops and comes back finds it.
 * - **Resume.** An id is `<epoch>.<n>`: the feed's start and the event's place. A reader that comes back with
 *   `Last-Event-ID` (EventSource sends it on its own) is sent every kept event after it, then the live ones, so it
 *   misses none and sees none twice. When what it missed is no longer kept, or the feed has restarted since, it is
 *   sent a `gap` event first, then what is kept.
 * - **Backpressure.** A reader is a place in the feed's ring, not a queue: the backend writes it the next events
 *   only while its socket drains, so what it holds for a slow reader is its socket's buffer (one write past Node's
 *   high-water mark at most) and the ring it shares, never more. A reader that falls further behind than the ring is
 *   sent a `gap` and goes on from the oldest event kept; it is never dropped for being slow.
 * - **Failures.** An upstream that answers other than 200, or is lost, ends each reader with a `shem-error` event
 *   (the client's `ShemError` fields) and the feed with it; the next reader starts a new one.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import { kindOf } from "../core/client.ts"
import { copy } from "../core/copy.ts"
import type { Held } from "./sessions.ts"

export interface FeedOptions {
  /** Events kept per feed: for readers that come back, and the most any reader can be behind. */
  readonly ring: number
  /** How long a feed outlives its last reader. */
  readonly idleMs: number
  readonly heartbeatMs: number
}

export const FEED_DEFAULTS: FeedOptions = { ring: 1000, idleMs: 30_000, heartbeatMs: 15_000 }

export interface Kept { readonly n: number; readonly data: string }

interface Reader {
  readonly res: ServerResponse
  /** The next event's place to send it. */
  next: number
  /** The most events it has been behind. */
  maxBehind: number
  gaps: number
}

interface Feed {
  readonly key: string
  readonly connection: string
  readonly scope: string
  readonly epoch: string
  readonly ring: Array<Kept>
  readonly readers: Set<Reader>
  next: number
  idle: ReturnType<typeof setTimeout> | undefined
  readonly abort: AbortController
}

/** What a feed holds, for the tests: its ring, and each reader's lag and its socket's buffer. */
export interface FeedStats {
  readonly connection: string
  readonly scope: string
  readonly epoch: string
  readonly kept: number
  /** Events the feed has had. */
  readonly events: number
  readonly readers: ReadonlyArray<{ readonly behind: number; readonly maxBehind: number; readonly gaps: number; readonly buffered: number; readonly highWaterMark: number }>
}

const frame = (epoch: string, k: Kept) => `id: ${epoch}.${k.n}\ndata: ${k.data}\n\n`
const GAP = "event: gap\ndata: {}\n\n"

/** The scope's query on Shem's events route, from the reader's (`actor`, `key`; nothing else is passed on). */
export const scopeQuery = (search: string): string => {
  const given = new URLSearchParams(search)
  const q = new URLSearchParams()
  for (const p of ["actor", "key"]) { const v = given.get(p); if (v !== null) q.set(p, v) }
  const rest = q.toString()
  return rest === "" ? "?events" : `?events&${rest}`
}

/** Where a reader coming back with `last` starts: the place of the event after it, and whether it missed more than
 *  the ring keeps or the feed restarted (a `gap`). `next` is the place the feed's next event will take. */
export const resumeFrom = (last: string | undefined, epoch: string, ring: ReadonlyArray<Kept>, next: number): { readonly gap: boolean; readonly from: number } => {
  const oldest = ring[0]?.n ?? next
  if (last === undefined || last === "") return { gap: false, from: next }
  const [e, n] = last.split(".")
  const at = Number(n)
  if (e !== epoch || !Number.isInteger(at) || at >= next) return { gap: true, from: oldest }
  if (at + 1 < oldest) return { gap: true, from: oldest }
  return { gap: false, from: at + 1 }
}

export const feeds = (options: FeedOptions = FEED_DEFAULTS) => {
  const all = new Map<string, Feed>()
  let epochs = 0

  /** Writes `reader` its next events while its socket drains; a place no longer kept is a gap. */
  const pump = (feed: Feed, reader: Reader) => {
    reader.maxBehind = Math.max(reader.maxBehind, feed.next - reader.next)
    while (!reader.res.writableNeedDrain && !reader.res.destroyed && reader.next < feed.next) {
      const oldest = feed.ring[0]?.n ?? feed.next
      if (reader.next < oldest) {
        reader.res.write(GAP)
        reader.gaps++
        reader.next = oldest
        continue
      }
      reader.res.write(frame(feed.epoch, feed.ring[reader.next - oldest]!))
      reader.next++
    }
  }

  const end = (feed: Feed, error: { kind: string; status: number | null; message: string }) => {
    if (all.get(feed.key) === feed) all.delete(feed.key)
    feed.abort.abort()
    for (const r of feed.readers) { r.res.end(`event: shem-error\ndata: ${JSON.stringify(error)}\n\n`) }
    feed.readers.clear()
    if (feed.idle !== undefined) clearTimeout(feed.idle)
  }

  const leave = (feed: Feed) => {
    if (feed.readers.size > 0 || feed.idle !== undefined) return
    feed.idle = setTimeout(() => { if (feed.readers.size === 0) { all.delete(feed.key); feed.abort.abort() } }, options.idleMs)
  }

  const open = (held: Held, name: string, scope: string): Feed => {
    const key = `${name}\u0000${scope}`
    const live = all.get(key)
    if (live !== undefined) return live
    const feed: Feed = {
      key, connection: name, scope, epoch: `${Date.now().toString(36)}${(epochs++).toString(36)}`, ring: [], readers: new Set(),
      next: 1, idle: undefined, abort: new AbortController()
    }
    all.set(key, feed)
    void (async () => {
      let upstream: Response
      try {
        upstream = await fetch(`${held.url}/${scope}`, { headers: { accept: "application/x-ndjson", ...held.headers }, signal: feed.abort.signal })
      } catch (e) {
        if (!feed.abort.signal.aborted) end(feed, { kind: "unreachable", status: null, message: copy.web.backend.didNotAnswer(held.url, String((e as { cause?: unknown }).cause ?? e).split("\n")[0]!) })
        return
      }
      if (upstream.status !== 200 || upstream.body === null) {
        const text = await upstream.text().catch(() => "")
        return end(feed, { kind: kindOf(upstream.status), status: upstream.status, message: text.slice(0, 300) })
      }
      const decoder = new TextDecoder()
      let partial = ""
      try {
        for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
          partial += decoder.decode(chunk, { stream: true })
          const lines = partial.split("\n")
          partial = lines.pop()!
          for (const line of lines) {
            if (line.trim() === "") continue
            feed.ring.push({ n: feed.next++, data: line })
            if (feed.ring.length > options.ring) feed.ring.shift()
          }
          for (const r of feed.readers) pump(feed, r)
        }
        if (!feed.abort.signal.aborted) end(feed, { kind: "unreachable", status: 200, message: copy.client.streamLost(copy.web.backend.streamEnded) })
      } catch (e) {
        if (!feed.abort.signal.aborted) end(feed, { kind: "unreachable", status: 200, message: copy.client.streamLost(String(e).split("\n")[0]!) })
      }
    })()
    return feed
  }

  /** A reader of `held`'s events in the scope `search` names, resumed from its `Last-Event-ID`. */
  const follow = (req: IncomingMessage, res: ServerResponse, held: Held, name: string, search: string) => {
    const feed = open(held, name, scopeQuery(search))
    if (feed.idle !== undefined) { clearTimeout(feed.idle); feed.idle = undefined }
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff",
      "x-accel-buffering": "no"
    })
    // (the first byte at once: a browser holds a stream's answer until it has one; decision 927)
    res.write("retry: 1000\n\n")
    res.on("error", () => {})
    const last = (req.headers["last-event-id"] as string | undefined) ?? new URLSearchParams(search).get("last") ?? undefined
    const { gap, from } = resumeFrom(last, feed.epoch, feed.ring, feed.next)
    const reader: Reader = { res, next: from, maxBehind: 0, gaps: 0 }
    if (gap) { res.write(GAP); reader.gaps++ }
    feed.readers.add(reader)
    pump(feed, reader)
    res.on("drain", () => pump(feed, reader))
    const beat = setInterval(() => { if (!res.writableNeedDrain && reader.next >= feed.next) res.write(": keep-alive\n\n") }, options.heartbeatMs)
    res.on("close", () => {
      clearInterval(beat)
      if (feed.readers.delete(reader)) leave(feed)
    })
  }

  const stats = (): ReadonlyArray<FeedStats> => [...all.values()].map((f) => ({
    connection: f.connection, scope: f.scope, epoch: f.epoch, kept: f.ring.length, events: f.next - 1,
    readers: [...f.readers].map((r) => ({
      behind: f.next - r.next, maxBehind: r.maxBehind, gaps: r.gaps, buffered: r.res.writableLength, highWaterMark: r.res.writableHighWaterMark
    }))
  }))

  const close = () => {
    for (const f of all.values()) {
      f.abort.abort()
      if (f.idle !== undefined) clearTimeout(f.idle)
      for (const r of f.readers) r.res.destroy()
    }
    all.clear()
  }

  return { follow, stats, close }
}

/**
 * What a caller may hold unread, on every provider: the one bound a
 * streaming function run or actor method keeps for a caller from Effect
 * code (or over HTTP).
 *
 * A caller holds an element from when the call answers it until the
 * caller reads it (its Channel's consumer takes it). While a caller holds
 * `HELD_ELEMENTS` elements, or `HELD_CHARS` characters of their JSON, the
 * producer waits for it to read:
 *
 * - a function run waits before it answers its next element, the element
 *   held by the run (not counted) until there is room for it;
 * - an actor's turn that would leave its caller holding more is not
 *   applied: the actor stays as it was, and the message waits, with the
 *   messages of its own invocation behind it, until there is room; the
 *   actor's other messages go on meanwhile (no order between messages is
 *   kept, decision 293).
 *
 * Where a caller holds nothing, one element (a function run's) or one
 * turn's elements (an actor's) is always admitted, however large: a
 * single element longer than `HELD_CHARS`, or a turn emitting more than
 * `HELD_ELEMENTS`, still goes on, held alone.
 *
 * One rule lets a caller go, with one number, on every provider: a
 * caller holds nothing from when its provider takes it as gone. That is at
 * once where the provider is told (the caller interrupts its call, closes
 * its Channel early, or goes away in a way the provider hears). Where it is
 * not told, the caller's liveness lease says: a caller outside the
 * provider's process renews a lease every `CALLER_RENEW`, and once it has
 * gone unrenewed for `CALLER_LEASE` the caller is taken as gone and its
 * calls are fenced: a call still running is interrupted (what is held for
 * its caller deleted, so its producer goes on) and its record collected; a
 * call that had ended keeps its end `END_KEPT` for a caller that was only
 * stalled and resumes. A caller that reconnects within the lease keeps its
 * calls; one that comes back later hears interruption.
 *
 * - memory and SQLite: the caller is in the provider's own process, so it
 *   is there or known gone, and needs no lease;
 * - Effect Cluster: one lease per process (`~owner/`), in the shared store;
 * - Cloudflare: one lease per Worker request (and one per function object
 *   whose code calls), in a Durable Object of its own, renewed by one timer
 *   whatever the number of calls; each call records its lease.
 * - Golem: one lease per call, kept by the call's inbox agent and renewed
 *   by each poll of it, which a router (an HTTP caller's) or a caller in a
 *   function's worker makes at least every 250 ms while the call is open;
 *   Golem ending a router tells that its client has gone.
 *
 * Over HTTP the caller is `Http.handler`: it takes an element from the call
 * only as the response's body is read, and a server that writes the body
 * through the socket's backpressure (Node's, the Worker runtime's) reads
 * it only as the client takes it, so a slow HTTP client holds its producer
 * back as a slow caller in Effect code does.
 *
 * What a callee holds of its senders' input is bounded the same way, by its own two numbers (ticket 111, decision
 * 794): a callee holds an element a sender sent it from when it is sent until the callee applies it (a turn of the
 * actor that handles it is saved; a function run takes it). While a callee holds `HELD_INPUT_ELEMENTS` elements, or
 * `HELD_INPUT_CHARS` characters of their JSON, sent by one sender on one invocation, that sender waits for it to
 * apply them:
 *
 * - a sender in Effect code (a streaming call's Channel, `Http.handler` reading a request's body for one) takes its
 *   next element from its own input only once there is room for it, the provider telling it of each element applied
 *   (`InvocationPort.start`'s `applied`);
 * - an actor's turn that would leave its callee holding more of its input is not applied: the actor stays as it was,
 *   and the message waits, with the messages of its own invocation behind it, until there is room, as for output.
 *
 * Where a callee holds none of a sender's input, one element (or one turn's elements) is always admitted, however
 * large. An actor caller is bounded as a receiver too: a turn that would leave it holding more than `HELD_ELEMENTS`
 * (or `HELD_CHARS`) elements of one invocation's output it has not applied waits, as for a caller in Effect code.
 * So every stream between two parties is bounded in both directions, and nothing a provider queues for a party grows
 * past these bounds while that party is slow. A sender that will not apply its callee's output until the callee has
 * applied its input, both full, waits for ever, as two programs writing each other through bounded pipes do.
 *
 * Receipts are not held to these bounds: a submitted invocation's record
 * keeps every element for whoever attaches, for its retention after the
 * end (`ReceiptRetention`, ticket 32; one record's size is ticket 34).
 */
import { Effect, Exit } from "effect"
import type { Cause, Channel, Pull } from "effect"
import * as Ch from "effect/Channel"

/** The most elements a caller holds unread before its producer waits. */
export const HELD_ELEMENTS = 10_000
/** The most characters of JSON a caller holds unread before its producer waits. */
export const HELD_CHARS = 8_000_000
/** The most elements a callee holds of one sender's input on one invocation, unapplied, before that sender waits. */
export const HELD_INPUT_ELEMENTS = 10_000
/** The most characters of JSON a callee holds of one sender's input on one invocation, unapplied, before that sender
 *  waits. */
export const HELD_INPUT_CHARS = 8_000_000
/** How often a caller outside the provider's process renews its liveness lease. */
export const CALLER_RENEW = 1_000
/** How long a caller's lease may go unrenewed before the caller is taken as gone and its calls are fenced. */
export const CALLER_LEASE = 10_000
/** How long a fenced call that had ended keeps its end, for a caller that was only stalled and resumes. */
export const END_KEPT = 15 * 60_000
/** How long one attach request over HTTP waits for its invocation's end before it answers "still running" (decision 517,
 *  its bound provisional): the same on every provider, and below the smallest request limit between a client and a
 *  Shem router. Golem cuts a raw HTTP handler at 300 s; nginx (`proxy_read_timeout`) and AWS's Application Load
 *  Balancer (its idle timeout) default to 60 s; Cloudflare documents none for a Worker while its client stays
 *  connected (its 125 s for an origin is unverified for a Worker's answer); Node's `server.timeout` is 0 and its
 *  `requestTimeout` covers receiving the request only. So 50 s: below 60 s by a margin for a proxy's own clock.
 *  `Http.provider`, the CLI and the MCP server attach again until the end. */
export const ATTACH_BOUND = 50_000
/** How long `GET /?events` stays silent before it sends a keep-alive, a blank line (ticket 561, decision 1186,
 *  provisional). An idle application sends no event for as long as it is quiet, and what sits between a server and its
 *  reader cuts a silent connection: proxies and load balancers at 60 s (nginx's `proxy_read_timeout`, AWS's
 *  Application Load Balancer), Node's `fetch` at 300 s. 15 s is a quarter of the smallest, so a proxy misses three
 *  before it would cut. Every reader of `?events` skips a blank line (the CLI's and the MCP server's `events`, the
 *  console's). Only `?events` needs one: every call's answer ends within `ATTACH_BOUND`. */
export const EVENTS_KEEPALIVE = 15_000
/** The lease Shem's providers default to: Effect Cluster's shard lease as Shem sets it (shem-cluster's
 *  `shardingDefaults` reads it here), the slowest storage accepted (decision 430). Memory and SQLite have no lease and
 *  take the same where a bound is a lease (`RefusedTurnWait`), so one law has one default on every provider. */
export const DEFAULT_LEASE = "15 seconds"
/** How many characters an element counts: those of its JSON (as on the wire). */
export const sizeOf = (json: unknown): number => JSON.stringify(json ?? null).length
/** Whether a caller holding `held` elements of `chars` characters has room for `count` more of `size` characters in
 *  all: it has where it holds none, whatever they are. */
export const hasRoom = (held: number, chars: number, count: number, size: number): boolean =>
  held === 0 || (held + count <= HELD_ELEMENTS && chars + size <= HELD_CHARS)

/** Whether a callee holding `held` elements of `chars` characters of a sender's input, unapplied, has room for `count`
 *  more of `size` characters in all: it has where it holds none, whatever they are. */
export const hasInputRoom = (held: number, chars: number, count: number, size: number): boolean =>
  held === 0 || (held + count <= HELD_INPUT_ELEMENTS && chars + size <= HELD_INPUT_CHARS)

/**
 * A function run's Channel (its elements JSON, as a provider's `call` answers them) run ahead of its caller, within
 * the bound: the run goes on while its caller holds room, each element held by the run until there is room for it,
 * and the caller reads what it holds. What the caller sends goes to the run as it is sent. Closing the Channel
 * interrupts the run.
 */
export const runAhead = (c: Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>): Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown> =>
  Ch.fromTransform((upstream: Pull.Pull<unknown, unknown, unknown>, scope) => Effect.gen(function* () {
    const pull = yield* Ch.toTransform(c)(upstream, scope)
    const items: Array<unknown> = []
    const sizes: Array<number> = []
    let chars = 0
    let end: Cause.Cause<unknown> | undefined
    let reader: (() => void) | undefined
    let runner: (() => void) | undefined
    const wakeReader = () => { const r = reader; reader = undefined; r?.() }
    const wakeRunner = () => { const r = runner; runner = undefined; r?.() }
    const run = Effect.gen(function* () {
      while (true) {
        const got = yield* Effect.exit(pull)
        if (Exit.isFailure(got)) { end = got.cause; wakeReader(); return }
        const size = sizeOf(got.value)
        while (!hasRoom(items.length, chars, 1, size)) yield* Effect.callback<void>((resume) => { runner = () => resume(Effect.void) })
        items.push(got.value); sizes.push(size); chars += size
        wakeReader()
      }
    })
    yield* Effect.forkIn(run, scope)
    const read: Pull.Pull<unknown, unknown, unknown> = Effect.suspend(() => {
      if (items.length > 0) {
        const v = items.shift()
        chars -= sizes.shift() ?? 0
        wakeRunner()
        return Effect.succeed(v)
      }
      if (end !== undefined) return Effect.failCause(end) as never
      return Effect.flatMap(Effect.callback<void>((resume) => { reader = () => resume(Effect.void) }), () => read)
    })
    return read
  }))

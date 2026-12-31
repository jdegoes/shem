/**
 * The input bound's marks add no commit of their own on a SQLite-backed Cluster (ticket 111). Its `~applied/` marks,
 * made one commit each as every store write was, added a commit an element on every input hop: measured 2026-12-25
 * (`code/shem-tickets/0111-parked-turns-unbounded.md`), 16.3 to 17.3 commits an element from a caller in Effect code
 * to an actor, 26.4 to 29.6 through a relay, 24.4 to 27.6 from an actor to a function run; every commit a synchronous
 * fsync on the event loop (ticket 113). Now a turn's snapshot and the marks it changes are issued together
 * (`TOGETHER`) and made in one transaction, and a function run's mark as it takes is made with the file's next write
 * (`SOON`). Counted through the provider's test hook on its writing connection (`statement`; ticket 443 moved the
 * connection into a worker): a write is a commit of its own when its transaction, `BEGIN` to `COMMIT`, made no other
 * write (every write outside the SQL client's transaction is made in one of its own, so that its commit is made off
 * the event loop).
 *
 * - TOC1: a caller in Effect code streams 40 elements to an echo actor on a runner over one SQLite file, reading each
 *   back: every write of the actor's snapshot and every `~applied/` mark (its turns', here) is made inside a
 *   transaction, never alone; and they are as many as the elements, so the check saw the turns.
 * - TOC2: the same through an actor feeding a function run that echoes: every `~applied/` mark (the actor's turns' and
 *   the run's as it takes) is made inside a transaction, never alone, but the run's first take's (`n` 1: as the run
 *   starts, the file may make no other write before the event loop turns, and `SOON` then makes it alone); at least
 *   two an element.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

/** The writes seen, by kind: an actor's snapshot or a `~applied/` mark, made alone (an autocommit) or in a transaction. */
const seen = { snapshot: { alone: 0, together: 0 }, applied: { alone: 0, together: 0 } }
/** The `~applied/` marks made alone: their values. */
const aloneMarks: Array<string> = []
let counting = false
const ACTORS = ["tocechoc/", "tocfeederc/"]
// (a delete is a write too: a creation mark's removal, made with the actor's first snapshot in one transaction)
const WRITE = /^\s*(insert|update|replace|delete)\b/i
/** The open transaction's writes: how many, and those of a kind counted (with a mark's value). */
let open: { writes: number; readonly counted: Array<{ readonly kind: { alone: number; together: number }; readonly mark: string | undefined }> } | undefined
const counts = (args: ReadonlyArray<unknown>) => {
  const key = args.find((a) => typeof a === "string")
  const kind = typeof key !== "string" ? undefined : ACTORS.some((a) => key.startsWith(a)) ? seen.snapshot : key.startsWith("~applied/") ? seen.applied : undefined
  return kind === undefined ? undefined : { kind, mark: kind === seen.applied ? String(args.find((a, i) => i > 0 && typeof a === "string")) : undefined }
}
const madeAlone = (c: { readonly kind: { alone: number }; readonly mark: string | undefined }) => { c.kind.alone++; if (c.mark !== undefined) aloneMarks.push(c.mark) }
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  statement: (c: { readonly kind: string; readonly sql: string; readonly params: ReadonlyArray<unknown>; readonly tx: boolean }) => {
    if (!counting) return
    // (a transaction's ends, made as a script (`exec`) or a statement: the SQL client's `BEGIN` is a statement)
    if (/^\s*begin\b/i.test(c.sql)) { open = { writes: 0, counted: [] }; return }
    if (/^\s*(commit|end)\b/i.test(c.sql)) {
      const t = open
      open = undefined
      if (t !== undefined) for (const w of t.counted) { if (t.writes === 1) madeAlone(w); else w.kind.together++ }
      return
    }
    if (/^\s*rollback\s*$/i.test(c.sql)) { open = undefined; return }
    // (a write of any statement, the store's (`run`) or the SQL client's (`all`): a mark made in the SQL client's
    // transaction is made with its writes)
    if (c.kind === "exec" || !WRITE.test(c.sql)) return
    const w = counts(c.params)
    // (outside any transaction: an autocommit, a commit of its own)
    if (!c.tx) { if (w !== undefined) madeAlone(w); return }
    if (open === undefined) open = { writes: 0, counted: [] }
    open.writes++
    if (w !== undefined) open.counted.push(w)
  }
}

const { Effect, Exit, Layer, Schema } = await import("effect")
const Ch = await import("effect/Channel")
const { Actor, Call, Fn, Method } = await import("shem")
const ShemCluster = await import("../src/shem-cluster.js")
type Eff<A> = import("effect").Effect.Effect<A, unknown>

const Echo = Actor.define("tocechoc", { make: { name: Schema.String }, methods: { echo: { receives: Schema.String, emits: Schema.String, result: Schema.Number } } })
const echo = Actor.implement(Echo)({ methods: { echo: Method.implement(Echo.methods.echo)({ on: { received: ({ element, emit }) => [emit(element)] } }) } })
const Through = Fn.define("tocthroughc", { receives: Schema.String, emits: Schema.String, result: Schema.Number })
const through = Fn.implement(Through)(() => Ch.fromTransform((upstream: Eff<string>) => Effect.succeed(upstream)) as never)
const Feeder = Actor.define("tocfeederc", { make: { name: Schema.String }, methods: { feed: { receives: Schema.String, emits: Schema.String, result: Schema.Number } } })
const feeder = Actor.implement(Feeder)({
  methods: {
    feed: Method.implement(Feeder.methods.feed)({
      calls: { f: Call.one(Through) },
      on: {
        start: ({ request }) => [request.f(undefined)],
        received: ({ element, calls, send }) => calls.f ? [send(calls.f, element)] : [],
        emitted: { f: ({ element, emit }) => [emit(element)] }
      }
    })
  }
})

const N = 40
/** `open`'s call streamed `N` elements on a host of its own over a fresh file, each read back, its writes counted. */
const streamed = (open: () => unknown) => Effect.scoped(Effect.gen(function* () {
  const scope = yield* Effect.scope
  const sqlite = join(tempDir(join(tmpdir(), "shem-cluster-turn-one-commit-")), "t.db")
  const port = yield* Effect.promise(() => portBlock(4))
  const ctx = yield* Layer.buildWithScope(ShemCluster.host({ actors: [echo, feeder], functions: through, sqlite, runner: { port } }) as never, scope)
  yield* Effect.provide(Effect.gen(function* () {
    const counter = { pulled: 0 }
    const input = Effect.sync(() => `e${counter.pulled++}`)
    const pull = (yield* Ch.toTransform(open() as import("effect").Channel.Channel<string, unknown, number, string>)(input as never, scope)) as Eff<string>
    seen.snapshot = { alone: 0, together: 0 }; seen.applied = { alone: 0, together: 0 }; aloneMarks.length = 0
    counting = true
    for (let i = 0; i < N; i++) assert.equal(yield* pull, `e${i}`)
    counting = false
  }), ctx as never)
}))
/** No snapshot made alone, nor a `~applied/` mark but those `first` allows (a run's first take: `SOON`'s mark of it,
 *  as the run starts, may find no other write of the file before the event loop turns). */
const alone = (first: (mark: AppliedMark) => boolean = () => false) => {
  assert.equal(seen.snapshot.alone, 0, `an actor's snapshot was committed alone ${seen.snapshot.alone} times, not in one commit with its turn's marks`)
  const left = aloneMarks.filter((m) => !first(JSON.parse(m) as AppliedMark))
  assert.equal(left.length, 0, `a ~applied/ mark was committed alone ${left.length} times: ${left.join(", ")}`)
}
type AppliedMark = { readonly n: number; readonly chars: number }

const toc1 = Effect.gen(function* () {
  yield* streamed(() => Actor.client(Echo)({ name: "t1" }).echo())
  alone()
  assert.ok(seen.snapshot.together >= N - 1 && seen.applied.together >= N - 1, `the check saw ${seen.snapshot.together} snapshots and ${seen.applied.together} ~applied/ marks for ${N} elements`)
  return `${seen.snapshot.together} snapshots and ${seen.applied.together} ~applied/ marks, each in a transaction`
})
const toc2 = Effect.gen(function* () {
  yield* streamed(() => Actor.client(Feeder)({ name: "t2" }).feed())
  alone((m) => m.n === 1)
  assert.ok(seen.applied.together >= 2 * (N - 1), `the check saw ${seen.applied.together} ~applied/ marks for ${N} elements through a run`)
  return `${seen.applied.together} ~applied/ marks, each in a transaction`
})

let failed = false
const check = async (name: string, body: Eff<string>) => {
  const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "120 seconds")))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`) }
}
await check("TOC1 Cluster on SQLite: a turn's snapshot and its ~applied/ mark are made in one commit, never alone", toc1 as Eff<string>)
await check("TOC2 Cluster on SQLite: a function run's ~applied/ mark as it takes is made with another write, never alone", toc2 as Eff<string>)
process.exit(failed ? 1 : 0)

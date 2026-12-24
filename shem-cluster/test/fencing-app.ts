/**
 * The fencing test's application (`fencing.ts`, and its runner process `fencing-runner.ts`): a ledger, an actor that
 * keeps the tags it was sent, in order. Its `slow` method stalls the whole process first, a synchronous busy wait of
 * `FENCE_STALL_MS` milliseconds (once per process; none where the variable is unset), as a runner whose event loop is
 * blocked (by SQLite waiting for another process's write lock, say) stalls: no heartbeat, no lock refresh, nothing.
 * Its `stamp` method keeps which process applied a tag; when, its runner's log says (the lease test, `lease-lapse.ts`).
 */
import { Schema } from "effect"
import { Actor } from "shem"

/** A round of the stall's pure arithmetic, timed once when the module loads (a handler reads no clock: the engine may
 *  evaluate one more than once for a turn; scripts/handler-purity.mjs in shem-golem). */
const ROUND = 100_000
const roundMs = (() => {
  const t = Date.now()
  let x = 0
  for (let n = 0; n < 20; n++) for (let i = 0; i < ROUND; i++) x = (x * 31 + i) % 1_000_003
  return Math.max((Date.now() - t) / 20, 0.001) + (x < 0 ? 1 : 0)
})()
let stalled = false
/** The process stalled about `FENCE_STALL_MS` (rounds of pure arithmetic, sized from `roundMs`), once. */
const stall = (): void => {
  const ms = Number(process.env.FENCE_STALL_MS ?? "0")
  if (stalled || !(ms > 0)) return
  stalled = true
  const rounds = Math.ceil(ms / roundMs)
  console.log(`stalling ${rounds} rounds (about ${ms} ms)`)
  let x = 0
  for (let n = 0; n < rounds; n++) for (let i = 0; i < ROUND; i++) x = (x * 31 + i) % 1_000_003
  console.log(`resumed after ${rounds} rounds${x < 0 ? "!" : ""}`)
}

export const Ledger = Actor.define("fence-ledger", {
  make: { k: Schema.String },
  methods: { add: { argument: { tag: Schema.String } }, slow: { argument: { tag: Schema.String } }, stamp: { argument: { tag: Schema.String } }, log: { result: Schema.Array(Schema.String) } }
})
export const ledger = Actor.implement(Ledger)({
  state: Schema.Array(Schema.String),
  methods: {
    add: ({ state, argument }) => { console.log(`applied ${argument.tag} after ${state.join(",") || "nothing"}`); return { state: [...state, argument.tag], do: [] } },
    slow: ({ state, argument }) => { stall(); return { state: [...state, argument.tag], do: [] } },
    // (the tag and the process that applied it: `<tag>@<FENCE_NAME>`; when, the runner's log says, each line stamped
    // with its time as it is written, fencing-runner.ts, not the handler, which reads no clock)
    stamp: ({ state, argument }) => {
      const entry = `${argument.tag}@${process.env.FENCE_NAME ?? "p"}`
      console.log(`stamped ${entry}`)
      return { state: [...state, entry], do: [] }
    },
    log: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: [] }) }
})

/** The leases of the fencing test: short, so a stall of 20 s outlives them many times (a runner keeps a shard here for
 *  the lease less 3 s since its last refresh began: 3 s). */
export const sharding = { shardLockExpiration: "6 seconds", shardLockRefreshInterval: "1 second", runnerHealthCheckInterval: "1 second" } as const

/**
 * The fencing test's application (`fencing.ts`, and its runner process `fencing-runner.ts`): a ledger, an actor that
 * keeps the tags it was sent, in order. Its `slow` method stalls the whole process first, a synchronous busy wait of
 * `FENCE_STALL_MS` milliseconds (once per process; none where the variable is unset), as a runner whose event loop is
 * blocked (by SQLite waiting for another process's write lock, say) stalls: no heartbeat, no lock refresh, nothing.
 * Its `stamp` method keeps which process applied a tag, and when (the lease test, `lease-lapse.ts`).
 */
import { Schema } from "effect"
import { Actor } from "shem"

let stalled = false
const stall = (): void => {
  const ms = Number(process.env.FENCE_STALL_MS ?? "0")
  if (stalled || !(ms > 0)) return
  stalled = true
  console.log(`stalling ${ms} ms at ${Date.now()}`)
  const end = Date.now() + ms
  while (Date.now() < end) { /* the event loop blocked */ }
  console.log(`resumed at ${Date.now()}`)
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
    // (the tag, the process that applied it, and when: `<tag>@<FENCE_NAME>@<ms>`)
    stamp: ({ state, argument }) => {
      const entry = `${argument.tag}@${process.env.FENCE_NAME ?? "p"}@${Date.now()}`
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

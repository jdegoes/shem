/**
 * The fencing test's application (`fencing.ts`, and its runner process `fencing-runner.ts`): a ledger, an actor that
 * keeps the tags it was sent, in order. Its `slow` method stalls the whole process first, a synchronous wait until the
 * file `FENCE_GATE` names exists (once per process; none where the variable is unset), as a runner whose event loop is
 * blocked (by SQLite waiting for another process's write lock, say) stalls: no heartbeat, no lock refresh, nothing.
 * The test opens the gate (writes the file) once it has seen what must happen while the runner is frozen (ticket 186:
 * the stall was a busy wait of `FENCE_STALL_MS`, sized from a round of arithmetic timed when the module loaded, and ran
 * 9.9 s of its 20 under a full suite's load, so the test's takeover raced it).
 * Its `stamp` method keeps which process applied a tag; when, its runner's log says (the lease test, `lease-lapse.ts`).
 */
import { Schema } from "effect"
import { existsSync } from "node:fs"
import { Actor } from "shem"

let stalled = false
// (test code only: a handler that reads a file and blocks its thread breaks what a real handler keeps, a pure turn the
// engine may evaluate more than once. It is done here only to freeze the runner as a blocked event loop would; never
// copy it into an application's handler.)
// (the thread itself waits between looks at the gate: Atomics.wait blocks it, timers and IO included, as a blocked event
// loop is; no clock is read, and nothing decides by time when the stall ends)
const pause = new Int32Array(new SharedArrayBuffer(4))
/** The process stalled until the gate `FENCE_GATE` is opened, once. */
const stall = (): void => {
  const gate = process.env.FENCE_GATE
  if (stalled || gate === undefined || gate === "") return
  stalled = true
  console.log(`stalling until the gate opens`)
  while (!existsSync(gate)) Atomics.wait(pause, 0, 0, 20)
  console.log(`resumed: the gate opened`)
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

/** The leases of the fencing test: short, so a stall held until the test has seen the takeover outlives them many
 *  times (a runner keeps a shard here for the lease less 3 s since its last refresh began: 3 s). */
export const sharding = { shardLockExpiration: "6 seconds", shardLockRefreshInterval: "1 second", runnerHealthCheckInterval: "1 second" } as const

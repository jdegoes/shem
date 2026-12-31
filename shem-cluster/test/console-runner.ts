/**
 * A throwaway Cluster server for the console's tests (code/shem-console, ticket 221): one runner, on a SQLite file in a
 * temporary folder of its own (deleted when it exits, `temp.ts`), serving the client API on an HTTP port with the
 * inspection routes behind a bearer token. Its actor is `counter` (`make: { start }`, `add { by }`, `get`), and it
 * makes `CONSOLE_COUNTERS` of them (default 3) before it says it is ready:
 *
 *     CONSOLE_TOKEN=<token> node dist/test/console-runner.js
 *
 * It takes its two ports from `SHEM_TEST_PORTS` (`ports.ts`), or a random block, and prints one line,
 * `ready {"url", "types", "keys"}`, once the counters are made. The console's fixture starts it tethered to the
 * test that owns it (decision 944) and stops it with its process tree; it holds nothing past its process.
 */
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Effect, Layer, Schema } from "effect"
import { Actor, Http } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: { add: { argument: { by: Schema.Number }, result: Schema.Number }, get: { result: Schema.Number } }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: {
    add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }),
    get: ({ state, succeed }) => ({ state, do: [succeed(state)] })
  }
})

const token = process.env.CONSOLE_TOKEN ?? ""
if (token === "") throw new Error("console-runner: CONSOLE_TOKEN is not set")
const n = Number(process.env.CONSOLE_COUNTERS ?? 3)
const dir = tempDir(join(tmpdir(), "shem-cluster-console-"))
const base = await portBlock(2)
const http = base + 1
const url = `http://127.0.0.1:${http}`
// (the process ends with its owner: SIGTERM from the fixture, and `temp.ts` deletes the folder on exit)
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => process.exit(0))

await Effect.runPromise(Effect.gen(function* () {
  yield* Layer.build(ShemCluster.host({ actors: [counter], sqlite: join(dir, "console.db"), runner: { port: base }, http: { port: http, inspection: Http.bearer({ token }) } }) as never)
  const keys: Array<string> = []
  for (let i = 0; i < n; i++) {
    const made = yield* Effect.promise(() => fetch(`${url}/counter`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ start: i }) })
      .then(async (r) => ({ status: r.status, text: await r.text() })))
    if (made.status !== 200) throw new Error(`console-runner: POST /counter answered ${made.status} ${made.text}`)
    keys.push((JSON.parse(made.text) as { key: string }).key)
  }
  console.log(`ready ${JSON.stringify({ url, types: ["counter"], keys })}`)
  yield* Effect.never
}).pipe(Effect.scoped) as Effect.Effect<never>)

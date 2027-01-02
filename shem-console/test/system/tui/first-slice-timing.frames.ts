// Ticket 189, timing (on Bun, npm run properties): the terminal console's live tail at 1 000 events a second holds
// the 50 ms frame budget, and the console starts within the budget the architecture note records. Over a firehose
// standing in for Shem (test/fixture/firehose.ts). Frames: OpenTUI's native test renderer at 140×40, a frame
// rendered every 16 ms for 3 s while the stream flows, each frame's time (settle and render) measured; the median
// over five runs of each run's 95th percentile is under 50 ms. Start: `bun src/tui/main.ts` under a pseudo-terminal,
// from spawn to the first frame that shows the list; the median of five is under START_BUDGET_MS, each start's phases
// logged (ticket 569: first byte, the list's header, its first row). `bun test`, by
// path (run.mjs --timing; decision 916).
import assert from "node:assert/strict"
import { afterAll, beforeAll, test } from "bun:test"
import * as OpenTuiTest from "@effect/ui-opentui/testing/OpenTuiTest"
import { Effect } from "effect"
import { Screen } from "../../../src/core/console.ts"
import { clientLayer } from "../../../src/tui/main.ts"
import { TuiConsole } from "../../../src/tui/views.ts"
import { type Firehose, median, percentile, startFirehose } from "../../fixture/firehose.ts"
import { PACKAGE } from "../../fixture/shem-dev.ts"
import { startBudgetOf } from "./start-budget.ts"

// (the start budget: 1 500 ms, or the CI job's explicit override; decision 1022)
const BUDGET_MS = 50, START_BUDGET_MS = startBudgetOf(process.env), RUNS = 5
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
let hose: Firehose
beforeAll(async () => { hose = await startFirehose(1000) })
afterAll(async () => { await hose?.close() })

test(`the tail at 1 000 events a second: the median p95 frame is under ${BUDGET_MS} ms`, async () => {
  const layer = clientLayer({ url: hose.url, types: ["counter", "cart"], headers: {} })
  const p95s: Array<number> = [], maxes: Array<number> = [], counts: Array<string> = []
  for (let run = 0; run < RUNS; run++) {
    const r = await Effect.runPromise(Effect.gen(function*() {
      const app = yield* OpenTuiTest.mount(TuiConsole, { start: [Screen.Actors({}), Screen.Events()], width: 140, height: 40 }, { width: 140, height: 40 })
      for (let i = 0; i < 400 && !/showing \d+ of \d+/.test(yield* app.render); i++) yield* Effect.sleep("10 millis")
      yield* Effect.sleep("1 second")
      const times: Array<number> = []
      for (const end = Date.now() + 3000; Date.now() < end;) {
        const t0 = performance.now()
        yield* app.settle
        yield* app.render
        times.push(performance.now() - t0)
        yield* Effect.sleep("16 millis")
      }
      const shown = /showing \d+ of (\d+)/.exec(yield* app.render)?.[1] ?? "?"
      return { times, shown }
    }).pipe(Effect.provide(layer), Effect.scoped))
    p95s.push(percentile(r.times, 0.95)); maxes.push(Math.max(...r.times)); counts.push(r.shown)
  }
  console.log(`[timing] tui tail: p95 frame per run ${p95s.map((x) => x.toFixed(1)).join(", ")} ms (median ${median(p95s).toFixed(1)}); longest ${maxes.map((x) => x.toFixed(1)).join(", ")} ms; rows held ${counts.join(", ")}`)
  assert.ok(counts.every((c) => Number(c) > 2000), `the tail took in the stream: ${counts}`)
  assert.ok(median(p95s) < BUDGET_MS, `the median p95 frame ${median(p95s).toFixed(1)} ms is over ${BUDGET_MS} ms`)
}, 120_000)

test(`the console starts within ${START_BUDGET_MS} ms (the median of ${RUNS})`, async () => {
  const starts: Array<number> = []
  // (ticket 569: each start's phases, spawn to each: the first byte the process writes (bun and the modules loaded,
  //  the renderer up), the list's header drawn (the frame up, before its rows), and the list's first row (its read
  //  answered). Logged, so a slower start says which phase took the time)
  const phases: Array<{ readonly first: number; readonly header: number; readonly row: number }> = []
  for (let run = 0; run < RUNS; run++) {
    let screen = "", first = NaN, header = NaN
    const t0 = performance.now()
    const proc = Bun.spawn([process.execPath, "src/tui/main.ts", "--url", hose.url, "--types", "counter,cart"], {
      cwd: PACKAGE, env: { ...process.env },
      terminal: { cols: 120, rows: 30, data: (_t, d) => {
        if (Number.isNaN(first)) first = performance.now() - t0
        screen += new TextDecoder().decode(d)
        if (Number.isNaN(header) && screen.includes("LAST ACTIVITY")) header = performance.now() - t0
      } }
    })
    // (OpenTUI writes only the cells that change: the list is drawn once its header and its first row are)
    const drawn = () => screen.includes("LAST ACTIVITY") && screen.includes("create:0000")
    for (const until = Date.now() + 15_000; !drawn() && Date.now() < until;) await sleep(5)
    const took = performance.now() - t0
    assert.ok(drawn(), `run ${run}: no list drawn:\n${JSON.stringify(screen.slice(-1500))}`)
    starts.push(took)
    phases.push({ first, header, row: took })
    proc.terminal!.write("q")
    const code = await Promise.race([proc.exited, sleep(10_000).then(() => "timeout" as const)])
    if (code === "timeout") { proc.kill("SIGKILL"); assert.fail("q did not quit") }
    assert.equal(code, 0)
  }
  console.log(`[timing] tui start: spawn to the list's first frame ${starts.map((x) => x.toFixed(0)).join(", ")} ms (median ${median(starts).toFixed(0)})`)
  const phase = (k: "first" | "header" | "row") => phases.map((p) => p[k])
  console.log(`[timing] tui start phases (ticket 569), spawn to: first byte ${phase("first").map((x) => x.toFixed(0)).join(", ")} ms (median ${median(phase("first")).toFixed(0)}); header ${phase("header").map((x) => x.toFixed(0)).join(", ")} ms (median ${median(phase("header")).toFixed(0)}); first row ${phase("row").map((x) => x.toFixed(0)).join(", ")} ms (median ${median(phase("row")).toFixed(0)})`)
  assert.ok(median(starts) < START_BUDGET_MS, `the median start ${median(starts).toFixed(0)} ms is over ${START_BUDGET_MS} ms`)
}, 120_000)

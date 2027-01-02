// Tickets 572 and 588, a plant: two cases that fail by design, skipped unless `$SHEM_CONSOLE_PLANT_ARTIFACTS` is 1.
// walk.walk.ts runs this file in a child vitest of its own, with the walks' artifacts on and in a folder of its own,
// and reads what each failed case kept there: the case that times out while its walk closes, its trace in its folder
// (572); the case of two walks, each walk's trace and screenshot (588).
import { afterAll, beforeAll, describe, it } from "vitest"
import { PLANT_CLOSE_HOLD_MS, PLANT_CLOSING_MS, PLANT_TWO_WALKS_MS, scaled, type Servers, startServers, startWalk } from "./walk.ts"

describe.runIf(process.env.SHEM_CONSOLE_PLANT_ARTIFACTS === "1")("failed cases' artifacts (planted)", () => {
  let servers: Servers
  beforeAll(async () => { servers = await startServers() }, scaled(120_000))
  afterAll(async () => { await servers?.stop() }, scaled(30_000))

  it("a case that times out while its walk closes", async () => {
    // (the hold spans the case's 10 s bound, both scaled: it times out after close wrote the trace and before close
    //  is done)
    const started = Date.now()
    const walk = await startWalk({ servers, holdCloseMs: PLANT_CLOSE_HOLD_MS - (Date.now() - started) })
    await walk.close()
  }, PLANT_CLOSING_MS)

  it("a case of two walks", async () => {
    for (let n = 0; n < 2; n++) { const walk = await startWalk({ servers }); await walk.close() }
    throw new Error("the case fails after both walks closed")
  }, PLANT_TWO_WALKS_MS)
})

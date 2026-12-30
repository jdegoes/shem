// Ticket 332, integration: the walk helper's start-up (test/system/web/walk.ts): it starts #331's fixture and the
// console's backend over it, reads the URL the backend printed, and stops both (their PIDs and descendants), whether
// the walk passes or fails.
import { assert, describe, it } from "vitest"
import { startServers, withServers } from "../system/web/walk.ts"
import { descendants } from "../fixture/shem-dev.ts"

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

describe("the walk helper's servers", () => {
  it("starts the fixture and the backend, reads the printed URL, and stops both", async () => {
    const s = await startServers()
    const pids = [s.dev.pid, ...descendants(s.dev.pid), s.web.pid, ...descendants(s.web.pid)]
    try {
      assert.match(s.web.url, /^http:\/\/127\.0\.0\.1:\d+\/\?secret=[\w-]+$/)
      const first = await fetch(s.web.url, { redirect: "manual" })
      assert.strictEqual(first.status, 303, "the printed URL opens a session")
      const cookie = first.headers.get("set-cookie")!.split(";")[0]!
      const r = await fetch(`${s.web.origin}/shem/counter?limit=10`, { headers: { cookie } })
      assert.strictEqual(r.status, 200, "and reaches the gated fixture through the backend")
    } finally { await s.stop() }
    for (const pid of pids) assert.isFalse(alive(pid), `pid ${pid} is left`)
  }, 120_000)

  it("stops both when the walk fails", async () => {
    let pids: ReadonlyArray<number> = []
    const failed = await withServers({}, async (s) => {
      pids = [s.dev.pid, ...descendants(s.dev.pid), s.web.pid, ...descendants(s.web.pid)]
      throw new Error("a planted failure")
    }).then(() => undefined, (e: Error) => e.message)
    assert.strictEqual(failed, "a planted failure")
    assert.isAbove(pids.length, 2)
    for (const pid of pids) assert.isFalse(alive(pid), `pid ${pid} is left`)
  }, 120_000)
})

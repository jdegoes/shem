// Ticket 449, unit: the console's test lock goes to waiters first come, first served. Three waiters that ask in a known
// order reach the queue's head in that order, and a holder that releases and asks again joins at the back; a planted
// twin that hands the lock to whoever asked last (as retrying without a queue does, since a re-asker retries first)
// lets the re-asker win, and fails. A dead head (no such process) and a reused-PID head (a live PID started at another
// time) are both passed by the next live waiter in one look; and a real process, killed, stops blocking the queue.
import { assert, describe, it } from "@effect/vitest"
import { spawn } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
// @ts-expect-error (a plain .mjs module, no types)
import { dequeue, enqueue, headOf, startOf } from "../lock-queue.mjs"

type Start = (pid: number) => string | null
const enq = enqueue as (dir: string, pid: number, now: number, start: string | null) => string
const head = headOf as (dir: string, start?: Start) => string | undefined
const deq = dequeue as (dir: string, name: string) => void
const withDir = (f: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), "shem-console-lockqueue-"))
  try { f(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}
/** Every PID alive, each started at "t<pid>". */
const allLive: Start = (pid) => `t${pid}`

/** Who takes the lock, in turn, as `next` chooses among the waiting: A, B and C ask in that order while H holds it;
 *  H releases and at once asks again. */
const order = (next: (dir: string) => string | undefined): ReadonlyArray<string> => {
  const out: Array<string> = []
  withDir((dir) => {
    const who = new Map<string, string>()
    let t = 1
    const ask = (name: string, pid: number) => who.set(enq(dir, pid, t++, `t${pid}`), name)
    ask("A", 101); ask("B", 102); ask("C", 103)
    // (H releases and asks again at once: it arrives after A, B and C)
    ask("H", 100)
    for (let i = 0; i < 4; i++) {
      const n = next(dir)!
      out.push(who.get(n)!)
      deq(dir, n)
    }
  })
  return out
}

describe("the console's test lock is first come, first served (ticket 449)", () => {
  it("waiters reach the head in the order they asked; a holder that asks again goes to the back", () => {
    assert.deepStrictEqual(order((dir) => head(dir, allLive)), ["A", "B", "C", "H"])
  })

  it("planted twin: handing the lock to whoever asked last lets the re-asker win, and fails the order", () => {
    const newest = (dir: string) => readdirSync(join(dir, "queue")).sort().at(-1)
    assert.notDeepEqual(order(newest), ["A", "B", "C", "H"])
    assert.strictEqual(order(newest)[0], "H", "the holder that asked again first")
  })

  it("a dead head and a reused-PID head are passed by the next live waiter in one look", () => withDir((dir) => {
    const dead = enq(dir, 201, 1, "t201")
    const reused = enq(dir, 202, 2, "t202")
    const live = enq(dir, 203, 3, "t203")
    const start: Start = (pid) => pid === 201 ? null : pid === 202 ? "started later" : `t${pid}`
    assert.strictEqual(head(dir, start), live)
    assert.deepStrictEqual(readdirSync(join(dir, "queue")), [live], "the dead entries are removed")
    void dead; void reused
  }))

  it("a real waiter, killed, stops blocking the queue", async () => {
    const dir = mkdtempSync(join(tmpdir(), "shem-console-lockqueue-"))
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" })
    try {
      const pid = child.pid!
      const gone = new Promise((done) => child.once("exit", done))
      const first = enq(dir, pid, 1, (startOf as Start)(pid))
      const me = enq(dir, process.pid, 2, (startOf as Start)(process.pid))
      assert.strictEqual(head(dir), first, "a live waiter keeps its turn")
      child.kill("SIGKILL")
      await gone
      assert.strictEqual(head(dir), me, "its process gone, the next waiter is the head")
    } finally { child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }) }
  })
})

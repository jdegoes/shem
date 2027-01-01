// Ticket 331, integration: the fixture (test/fixture/shem-dev.ts) itself. Two run side by side without sharing a
// port or a file; a failed test still stops its server (its PID and every descendant) and removes its folder; a
// server that ignores SIGTERM is gone, its child too, once stop resolves (ticket 445); the
// gated variant refuses a request without its token and accepts one with it; and the shop seed tells its story, the
// copied canon's laws holding over what Shem serves (test/fixture/canon/).
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { brokenLaws } from "../fixture/canon/shop-laws.ts"
import { story } from "../fixture/canon/story.ts"
import { descendants, type Dev, PACKAGE, spawnTethered, startDev, withDev } from "../fixture/shem-dev.ts"
import { printLogOnFailure } from "../fixture/vitest-log.ts"

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

let shop: Dev
beforeAll(async () => { shop = await startDev({ seed: "shop" }) }, 180_000)
afterAll(async () => { await shop?.stop() }, 30_000)
printLogOnFailure(() => [shop])

describe("the fixture", () => {
  it("two fixtures run side by side without sharing a port or a file", async () => {
    const [a, b] = await Promise.all([startDev(), startDev({ gated: true })])
    try {
      assert.notStrictEqual(a.url, b.url)
      assert.notStrictEqual(a.dir, b.dir)
      const keys = async (d: Dev) => ((await (await fetch(`${d.url}/counter?limit=100`, { headers: d.headers })).json()) as { actors: ReadonlyArray<{ key: string }> }).actors.map((x) => x.key)
      const [ka, kb] = await Promise.all([keys(a), keys(b)])
      assert.strictEqual(ka.length, 3)
      assert.strictEqual(kb.length, 3)
      assert.deepStrictEqual(ka.filter((k) => kb.includes(k)), [], "each has its own store")
    } finally { await Promise.all([a.stop(), b.stop()]) }
  }, 180_000)

  it("a failed test still stops its server, its descendants, and removes its folder", async () => {
    let seen: { pid: number; tree: ReadonlyArray<number>; dir: string } | undefined
    const failed = await withDev({}, async (dev) => {
      seen = { pid: dev.pid, tree: descendants(dev.pid), dir: dev.dir }
      assert.isTrue(existsSync(dev.dir))
      throw new Error("a planted failure")
    }).then(() => undefined, (e: Error) => e)
    assert.strictEqual(failed?.message, "a planted failure")
    assert.isAbove(seen!.tree.length, 0, "dev runs its module in a child of its own")
    for (const pid of [seen!.pid, ...seen!.tree]) assert.isFalse(alive(pid), `pid ${pid} is left`)
    assert.isFalse(existsSync(seen!.dir), "its folder is removed")
  }, 120_000)

  it("a server that ignores SIGTERM, and its child, are gone once stop resolves (#445)", async () => {
    const server = spawnTethered([join(PACKAGE, "test", "fixture", "term-ignorer.mjs")], { cwd: PACKAGE })
    const ready = await new Promise<number>((go, fail) => {
      server.child.stdout!.on("data", (b) => { const m = /ready (\d+)/.exec(String(b)); if (m !== null) go(Number(m[1])) })
      server.child.once("exit", (code) => fail(new Error(`the ignorer exited ${code} before it was ready`)))
    })
    const pids = [server.child.pid!, ready]
    try {
      await server.stop()
      for (const pid of pids) assert.isFalse(alive(pid), `pid ${pid} is left once stop resolved`)
    } finally { for (const pid of pids) { try { process.kill(pid, "SIGKILL") } catch { /* gone */ } } }
  }, 60_000)

  it("the gated variant refuses a request without its token and accepts one with it", async () => {
    await withDev({ gated: true }, async (dev) => {
      assert.oneOf((await fetch(`${dev.url}/counter?limit=1`)).status, [401, 403])
      assert.oneOf((await fetch(`${dev.url}/counter?limit=1`, { headers: { authorization: "Bearer not-the-token" } })).status, [401, 403])
      assert.strictEqual((await fetch(`${dev.url}/counter?limit=1`, { headers: dev.headers })).status, 200)
    })
  }, 120_000)

  it(`the shop seed's laws hold: ${story.defectsOnV14} defects on v14, ${story.fixedOnV15} fixed on v15, ${story.defectsOnV15} again`, async () => {
    assert.deepStrictEqual(await brokenLaws(shop), [])
  })
})

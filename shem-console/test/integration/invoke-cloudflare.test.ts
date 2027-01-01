// Ticket 461, integration under `npm run properties` (the "integration (full)" tier, SHEM_CONSOLE_FULL=1): Invoke
// on Cloudflare local, its own suite with its own throwaway server: `shem serve --provider cloudflare-local` of the
// Cloudflare package's CLI test app on Miniflare (inspection open on loopback, #413), as the capability map's suite
// starts it. The probe sees the method list; Invoke over the real client lists the counter's methods in their order;
// the form's call answers as Shem keeps it, checked against the result schema; and `fail`, whose typed error is
// `"nope"`, answers Shem's 422, which Invoke checks against the error schema. The package's copy of Shem is
// reinstalled first, under its own lock.
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { probe, stateOf } from "../../src/core/capabilities.ts"
import * as ShemClient from "../../src/core/client.ts"
import { copy } from "../../src/core/copy.ts"
import { coreLayer } from "../../src/core/services.ts"
import { Settings } from "../../src/core/settings.ts"
import { WebInvoke } from "../../src/web/invoke-view.ts"
import { overIo, settledIo } from "../fixture/settled.ts"
import { PACKAGE, spawnTethered } from "../fixture/shem-dev.ts"
import { settingsOf } from "../unit/harness.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
const CF = join(PACKAGE, "..", "shem-cloudflare")
const APP = join(CF, "test", "cli-app.ts")
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))
const npm = (script: string) => {
  const r = spawnSync("npm", ["run", script, "--silent"], { cwd: CF, encoding: "utf8", env: process.env, maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) throw new Error(`npm run ${script} in ${CF} exited ${r.status}:\n${r.stdout}\n${r.stderr}`)
}

describe.runIf(FULL)("Invoke on Cloudflare local (Miniflare, #461)", () => {
  let dir: string, url: string, key: string, server: ReturnType<typeof spawnTethered> | undefined, log = ""
  beforeAll(async () => {
    npm("reinstall")
    npm("build")
    dir = mkdtempSync(join(tmpdir(), "shem-console-invoke-cloudflare-"))
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "p", shem: { app: APP } }))
    const ports = join(dir, "ports.json")
    server = spawnTethered([join(CF, "node_modules", "shem", "bin", "shem.mjs"), "serve", "--provider", "cloudflare-local", "--app", APP, "--port", "0", "--ports-file", ports],
      { cwd: dir, dir, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" } })
    server.child.stdout!.on("data", (b) => { log += b })
    server.child.stderr!.on("data", (b) => { log += b })
    for (const until = Date.now() + 120_000; !existsSync(ports); await sleep(250))
      if (server.child.exitCode !== null || Date.now() > until) throw new Error(`shem serve --provider cloudflare-local did not start:\n${log}`)
    url = (JSON.parse(readFileSync(ports, "utf8")) as { url: string }).url
    const made = await fetch(`${url}/counter`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ start: 1 }) })
    const body = await made.text()
    assert.strictEqual(made.status, 200, body)
    key = (JSON.parse(body) as { key: string }).key
  }, 600_000)
  afterAll(async () => {
    await server?.stop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }, 60_000)

  const connection = () => ({ name: "cloudflare", url, types: ["counter"], production: false, provider: "cloudflare" as const })
  const layer = () => coreLayer.pipe(
    Layer.provideMerge(ShemClient.httpTracked({ connection: { url, types: ["counter"] }, base: url })),
    Layer.provideMerge(Layer.succeed(Settings, settingsOf())),
    Layer.provideMerge(AtomRegistry.layer),
    Layer.provideMerge(TestHost.layer()))
  const invoke = () => overIo(HtmlPlay.make(WebInvoke, { connection: connection(), target: { type: "counter", keys: [key], from: "actor" }, readAt: null, now: Date.now() }))
  const inspected = () => Effect.promise(async () => (await (await fetch(`${url}/counter/${encodeURIComponent(key)}`)).json() as { state: number }).state)

  it.live("the probe sees the method list; Invoke lists the counter's methods in their definition's order", () =>
    Effect.gen(function*() {
      const r = yield* probe({ url, headers: {}, types: ["counter"], provider: "cloudflare" })
      assert.isTrue(r._tag === "Probed" && stateOf(r.map, "methods") === "on", JSON.stringify(r))
      const play = yield* invoke()
      yield* settledIo()
      yield* play.expect(Locator.attr("data-method", "add")).toExist()
      const served = (yield* Effect.promise(async () => (await fetch(`${url}/counter?methods`)).json())) as { methods: ReadonlyArray<{ name: string }> }
      const shown = play.root.all(Locator.attr("data-method")).map((n: any) => Locator.textOf(n).split(" ")[0])
      assert.deepStrictEqual(shown, served.methods.map((m) => m.name))
    }).pipe(Effect.provide(layer()), Effect.scoped), 120_000)

  it.live("add from the form: the answer Shem keeps, checked against the result schema", () =>
    Effect.gen(function*() {
      const before = yield* inspected()
      const play = yield* invoke()
      yield* settledIo()
      yield* play.click(Locator.attr("data-method", "add"))
      yield* play.fire(Locator.attr("data-key", ".by"), "input", { value: "4" })
      yield* play.click(Locator.attr("data-part", "review"))
      yield* play.click(Locator.attr("data-part", "run"))
      yield* settledIo()
      yield* play.expect(Locator.attr("data-part", "check")).toHaveText(copy.invoke.check.result)
      assert.strictEqual(yield* inspected(), before + 4)
    }).pipe(Effect.provide(layer()), Effect.scoped), 120_000)

  it.live("fail: Shem's 422 is the method's typed error, checked against the error schema", () =>
    Effect.gen(function*() {
      const play = yield* invoke()
      yield* settledIo()
      yield* play.click(Locator.attr("data-method", "fail"))
      yield* play.click(Locator.attr("data-part", "review"))
      yield* play.click(Locator.attr("data-part", "run"))
      yield* settledIo()
      yield* play.expect(Locator.attr("data-part", "check")).toHaveText(copy.invoke.check.error)
      assert.include(play.root.all(Locator.attr("data-part", "answers")).map((n: any) => Locator.textOf(n)).join(""), copy.dialogFrame.errored(JSON.stringify("nope")))
    }).pipe(Effect.provide(layer()), Effect.scoped), 120_000)
})

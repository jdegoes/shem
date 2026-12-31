// Ticket 197, integration under `npm run properties` (the "integration (full)" tier, SHEM_CONSOLE_FULL=1): the
// capability map probed against each provider's own throwaway server, started through that provider package's
// harness, matches what the server answers on each route (test/fixture/capability-map.ts). Cluster: the package's
// sample runner (code/shem-cluster/src/main.ts, its inspection behind a bearer token); Cloudflare local: `shem serve
// --provider cloudflare-local` of the package's CLI test app (inspection open on loopback, #413), and the sample
// Worker with its inspection behind a token (code/shem-cloudflare/test/serve-inspected.mjs), on Miniflare. Golem is
// test/golem/capabilities.test.ts, under #198's `npm run golem` and its guards. Each package's copy of Shem is
// reinstalled first, under its own lock.
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { Effect } from "effect"
import { probe, stateOf } from "../../src/core/capabilities.ts"
import { matches } from "../fixture/capability-map.ts"
import { PACKAGE, spawnTethered } from "../fixture/shem-dev.ts"

const FULL = process.env.SHEM_CONSOLE_FULL === "1"
const CODE = join(PACKAGE, "..")
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms))

/** `npm run <script>` in a provider package, failing the setup with its output when it fails. */
const npm = (dir: string, script: string) => {
  const r = spawnSync("npm", ["run", script, "--silent"], { cwd: dir, encoding: "utf8", env: process.env, maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) throw new Error(`npm run ${script} in ${dir} exited ${r.status}:\n${r.stdout}\n${r.stderr}`)
}
const freePort = () => new Promise<number>((go) => {
  const s = createServer()
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => go(p)) })
})


describe.runIf(FULL)("the capability map on Effect Cluster", () => {
  const CLUSTER = join(CODE, "shem-cluster")
  const token = `cluster-${process.pid}-${Date.now()}`
  let dir: string, url: string, server: ReturnType<typeof spawnTethered> | undefined, log = ""
  beforeAll(async () => {
    npm(CLUSTER, "reinstall")
    npm(CLUSTER, "build")
    dir = mkdtempSync(join(tmpdir(), "shem-console-cluster-"))
    const [port, http] = [await freePort(), await freePort()]
    url = `http://127.0.0.1:${http}`
    server = spawnTethered([join(CLUSTER, "dist", "src", "main.js"), "--sqlite", join(dir, "cluster.db"), "--port", String(port), "--http", String(http)],
      { cwd: CLUSTER, dir, env: { ...process.env, SHEM_CLUSTER_INSPECT_TOKEN: token } })
    server.child.stdout!.on("data", (b) => { log += b })
    server.child.stderr!.on("data", (b) => { log += b })
    for (const until = Date.now() + 90_000; ; await sleep(250)) {
      const r = await fetch(`${url}/counter?limit=1`, { headers: { authorization: `Bearer ${token}` } }).catch(() => undefined)
      if (r?.status === 200) break
      if (server.child.exitCode !== null || Date.now() > until) throw new Error(`the Cluster runner did not answer:\n${log}`)
    }
    // (an actor to inspect)
    const made = await fetch(`${url}/counter`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ start: 1 }) })
    assert.strictEqual(made.status, 200, await made.text())
  }, 600_000)
  afterAll(async () => {
    await server?.stop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }, 60_000)

  it("the sample runner: each capability as the runner answers it, with the inspection token", async () => {
    // (the provider named, as the product's hosts name it: decision 986)
    const map = await matches(url, { authorization: `Bearer ${token}` }, "counter", { provider: "effect-cluster" })
    assert.strictEqual(map && stateOf(map, "inspect"), "on")
  })

  it("without the token the connect fails at its first request, as the runner refuses it", async () => {
    const result = await Effect.runPromise(probe({ url, headers: {}, types: ["counter"] }))
    assert.isTrue(result._tag === "Failed" && result.failure.kind === "token-refused", JSON.stringify(result))
  })
})

describe.runIf(FULL)("the capability map on Cloudflare local (Miniflare)", () => {
  const CF = join(CODE, "shem-cloudflare")
  const APP = join(CF, "test", "cli-app.ts")
  let dir: string, url: string, server: ReturnType<typeof spawnTethered> | undefined, log = ""
  beforeAll(async () => {
    npm(CF, "reinstall")
    npm(CF, "build")
    dir = mkdtempSync(join(tmpdir(), "shem-console-cloudflare-"))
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
    assert.strictEqual(made.status, 200, await made.text())
  }, 600_000)
  afterAll(async () => {
    await server?.stop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }, 60_000)

  it("shem serve on Miniflare, bound to loopback: inspection open (#413), and the map matches every capability", async () => {
    const map = await matches(url, {}, "counter", { provider: "cloudflare" })
    // (its Worker has no account REST API here, so listing is off in Shem's own words (a 501 with instead), never on:
    //  as documented, the Shem guide's inspection routes, "needing an account id and API token (`host`'s `api`, else
    //  501)", and the website's Cloudflare page, "without it, `GET /<actor>` answers 501")
    assert.strictEqual(map && stateOf(map, "list"), "off")
  })
})

describe.runIf(FULL)("the capability map on Cloudflare local, inspection on (Miniflare)", () => {
  const CF = join(CODE, "shem-cloudflare")
  const token = `cloudflare-${process.pid}-${Date.now()}`
  let url: string, server: ReturnType<typeof spawnTethered> | undefined, log = ""
  beforeAll(async () => {
    npm(CF, "reinstall")
    server = spawnTethered([join(CF, "test", "serve-inspected.mjs")], { cwd: CF, env: { ...process.env, SHEM_INSPECT_TOKEN: token } })
    server.child.stdout!.on("data", (b) => { log += b })
    server.child.stderr!.on("data", (b) => { log += b })
    for (const until = Date.now() + 120_000; !/"url"/.test(log); await sleep(250))
      if (server.child.exitCode !== null || Date.now() > until) throw new Error(`test/serve-inspected.mjs did not start:\n${log}`)
    url = (JSON.parse(log.split("\n").find((l) => l.includes("\"url\""))!) as { url: string }).url
    const made = await fetch(`${url}/counter`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ start: 1 }) })
    assert.strictEqual(made.status, 200, await made.text())
  }, 600_000)
  afterAll(async () => { await server?.stop() }, 60_000)

  it("the sample Worker: each capability as it answers it, with the inspection token", async () => {
    const map = await matches(url, { authorization: `Bearer ${token}` }, "counter", { provider: "cloudflare" })
    assert.strictEqual(map && stateOf(map, "inspect"), "on")
  })

  it("fails closed: without the token, or with another, no inspection answer, and the connect says the token is refused", async () => {
    for (const headers of [{}, { authorization: `Bearer not-${token}` }]) {
      assert.strictEqual((await fetch(`${url}/counter?limit=1`, { headers })).status, 401)
      const result = await Effect.runPromise(probe({ url, headers, types: ["counter"] }))
      assert.isTrue(result._tag === "Failed" && result.failure.kind === "token-refused", JSON.stringify(result))
    }
  })
})

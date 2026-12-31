// A throwaway Effect Cluster server for the console's tests (ticket 221), through code/shem-cluster's own harness:
// its console runner (test/console-runner.ts: one runner on a SQLite file in a temporary folder, the client API on an
// HTTP port, the inspection routes behind a bearer token, and a few counters made), with its port block and temporary
// folders from its own helpers (test/ports.ts, test/temp.ts). The runner is bundled here with esbuild (shem-cluster's
// own build is not run: its tsc over every test file is not this test's), and started tethered to this process
// (spawnTethered, decision 944), so it dies with its owner; `stop` ends its process tree and removes the bundle.
// Nothing leaves the machine. Cluster serves no events stream (`GET /?events` answers 501): what the Events screen's
// polling fallback runs against.
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { build } from "esbuild"
import { PACKAGE, spawnTethered } from "./shem-dev.ts"

export const CLUSTER = resolve(PACKAGE, "..", "shem-cluster")

export interface ClusterApp {
  readonly url: string
  readonly types: ReadonlyArray<string>
  readonly keys: ReadonlyArray<string>
  /** The inspection token, sent as a bearer token (the console's connection headers). */
  readonly headers: Readonly<Record<string, string>>
  readonly pid: number
  readonly stop: () => Promise<void>
}

export const startCluster = async (counters = 3): Promise<ClusterApp> => {
  // (shem-cluster's copy of ../shem made current, as its own tests run it; ../shem is built by the build tier)
  execFileSync("npm", ["run", "reinstall", "--silent"], { cwd: CLUSTER, stdio: "pipe" })
  const dir = mkdtempSync(join(tmpdir(), "shem-console-cluster-"))
  const out = join(dir, "console-runner.mjs")
  // (a bundle of ESM that `require`s Node's builtins: give it a require)
  const common = {
    absWorkingDir: CLUSTER, bundle: true, format: "esm", platform: "node", target: "node22", logLevel: "error",
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }
  } as const
  await build({ ...common, entryPoints: [join(CLUSTER, "test", "console-runner.ts")], outfile: out })
  // (ticket 463: Cluster makes its SQLite commits in a worker it starts from `./sqlite-worker.js` beside its own
  //  module, decision 1054, so the bundle carries the worker beside the runner)
  await build({ ...common, entryPoints: [join(CLUSTER, "src", "sqlite-worker.ts")], outfile: join(dir, "sqlite-worker.js") })
  const token = "console-cluster-token"
  const { child, stop: stopTree } = spawnTethered([out], {
    cwd: dir, dir, env: { ...process.env, CONSOLE_TOKEN: token, CONSOLE_COUNTERS: String(counters) }
  })
  let log = ""
  const ready = await new Promise<{ url: string; types: ReadonlyArray<string>; keys: ReadonlyArray<string> }>((go, fail) => {
    const timer = setTimeout(() => fail(new Error(`the Cluster runner said nothing ready in 60 s: ${log}`)), 60_000)
    const read = (b: Buffer) => {
      log += String(b)
      const line = log.split("\n").find((l) => l.startsWith("ready "))
      if (line !== undefined) { clearTimeout(timer); go(JSON.parse(line.slice("ready ".length))) }
    }
    child.stdout!.on("data", read)
    child.stderr!.on("data", (b: Buffer) => { log += String(b) })
    child.on("exit", (code) => { clearTimeout(timer); fail(new Error(`the Cluster runner exited ${code}: ${log}`)) })
  })
  return {
    ...ready, headers: { authorization: `Bearer ${token}` }, pid: child.pid!,
    stop: async () => { await stopTree(); rmSync(dir, { recursive: true, force: true }) }
  }
}

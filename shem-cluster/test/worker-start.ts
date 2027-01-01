/**
 * Ticket 464: Cluster's SQLite worker starts from its own source, so a bundled application needs no file beside
 * Cluster's code; and a worker that cannot start fails the store's open at once, naming it, never a hang. Ticket 443
 * started it from `new URL("./sqlite-worker.js", import.meta.url)`: the console's bundle of a Cluster host had no such
 * file, the worker died as it loaded, and with the worker unreferenced the loop could drain before its exit was told,
 * so the open never settled and Node exited 13 on the unsettled await (9 runs of 30), or the open failed with a bare
 * "Cannot find module" (21).
 *
 * - WS-1 a store whose worker cannot start fails its open with an error naming the worker, in a process that then ends
 *   on its own (`worker-start-child.ts`): a module it loads missing, a throw as it starts, an exit before it answers;
 *   each `RUNS` times, as the drain was a race. Each child is given `HUNG` (a hang bound, not a timing claim: it ends
 *   in well under a second).
 * - WS-2 a Cluster host bundled with esbuild into one file, alone in a folder (as the console bundles one; plain,
 *   minified, and keeping names), starts,
 *   opens its store and answers its calls (`console-runner.ts`'s `ready` line, made after its calls), within `HUNG`.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { tempDir } from "./temp.js"

/** How many times each of WS-1's modes runs. */
const RUNS = 10
/** How long a child may run before it is hung (ms). */
const HUNG = 30_000
let failed = false
const check = async (name: string, body: () => Promise<void>) => {
  try { await body(); console.log(`ok - ${name}`) } catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const dir = tempDir(join(tmpdir(), "shem-cluster-worker-start-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const here = dirname(fileURLToPath(import.meta.url))
/** The package (this file runs from dist/test). */
const pkg = join(here, "..", "..")

/** Runs `args` until it ends, or `until` says it is done (then it is killed), within `HUNG`: what it printed, its
 *  exit code, and whether it was hung. */
const run = (args: ReadonlyArray<string>, cwd: string, env: NodeJS.ProcessEnv = process.env, until?: (out: string) => boolean) =>
  new Promise<{ readonly out: string; readonly code: number | null; readonly hung: boolean; readonly ms: number }>((resolve) => {
    const started = performance.now()
    const child = spawn(process.execPath, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] })
    let out = "", hung = false, done = false
    const stop = setTimeout(() => { hung = true; child.kill("SIGKILL") }, HUNG)
    const read = (d: Buffer) => { out += String(d); if (!done && until?.(out)) { done = true; child.kill("SIGKILL") } }
    child.stdout.on("data", read)
    child.stderr.on("data", (d: Buffer) => { out += String(d) })
    child.on("close", (code) => { clearTimeout(stop); resolve({ out, code: done ? 0 : code, hung, ms: performance.now() - started }) })
  })

const modes = [
  { mode: "missing", want: /^failed: the SQLite worker of \S+ failed to start: Cannot find module/m },
  { mode: "throw", want: /^failed: the SQLite worker of \S+ failed to start: the worker threw as it started/m },
  { mode: "exit", want: /^failed: the SQLite worker of \S+ exited before it was ready \(code 3\)/m }
]
await check("WS-1 a store whose worker cannot start fails its open at once with an error naming the worker, and its process ends on its own", async () => {
  const wrong: Array<string> = []
  let longest = 0
  for (const { mode, want } of modes) for (let i = 0; i < RUNS; i++) {
    const r = await run([join(here, "worker-start-child.js"), join(dir, `ws1-${mode}-${i}.db`), mode], dir)
    longest = Math.max(longest, r.ms)
    const said = r.out.trim().split("\n").slice(-3).join(" | ").slice(0, 300)
    if (r.hung) wrong.push(`${mode} run ${i + 1}: still running ${HUNG} ms after it began: ${said}`)
    else if (!want.test(r.out)) wrong.push(`${mode} run ${i + 1}: exited ${r.code} without the open's failure naming the worker: ${said}`)
    else if (r.code !== 0) wrong.push(`${mode} run ${i + 1}: exited ${r.code}: ${said}`)
  }
  assert.deepEqual(wrong, [], wrong.join("\n"))
  console.log(`# ${modes.length * RUNS} children, the longest ${Math.round(longest)} ms`)
})

/** The ways WS-2 bundles: as the console does, minified, and keeping names (esbuild's `keepNames`, which wraps names
 *  inside a function in a helper defined outside it: the worker's source, a function's, must not depend on it). */
const bundlings = [{ name: "plain" }, { name: "minified", minify: true }, { name: "keepNames", keepNames: true }]
await check("WS-2 a Cluster host bundled with esbuild into one file, alone in its folder, opens its store and answers its calls (plain, minified, keeping names)", async () => {
  const wrong: Array<string> = []
  for (const { name, ...options } of bundlings) {
    const out = tempDir(join(dir, `bundle-${name}-`))
    const file = join(out, "console-runner.mjs")
    await build({
      entryPoints: [join(pkg, "test", "console-runner.ts")], absWorkingDir: pkg,
      bundle: true, format: "esm", platform: "node", target: "node22", outfile: file, logLevel: "error", ...options,
      banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }
    })
    // (the control: the bundle is the folder's one file, nothing of Cluster's beside it)
    assert.deepEqual(readdirSync(out), ["console-runner.mjs"], `the control: the ${name} bundle's folder holds more than the bundle`)
    // (its own temporary folder inside this one, removed with it: the host is killed once ready, and cleans nothing)
    const own = tempDir(join(dir, "tmp-"))
    const r = await run([file], out, { ...process.env, TMPDIR: own, CONSOLE_TOKEN: "ws2", CONSOLE_COUNTERS: "2" }, (o) => o.includes("\nready ") || o.startsWith("ready "))
    if (r.hung) wrong.push(`${name}: the bundled host said nothing ready in ${HUNG} ms: ${r.out.slice(-300)}`)
    else if (!/(^|\n)ready \{/.test(r.out)) wrong.push(`${name}: the bundled host exited ${r.code} before it was ready: ${r.out.slice(-300)}`)
  }
  assert.deepEqual(wrong, [], wrong.join("\n"))
})
process.exit(failed ? 1 : 0)

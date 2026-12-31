// `shem --provider cloudflare-local` (ticket 57): the application module bundled as a Worker (its entry `hostApp`,
// src/app-host.ts, the entry ticket 75's `deploy cloudflare` generates) and run on Miniflare as this package's tests
// run it (the binding SHEM to ShemActor, their compatibility date and flags), its Durable Object storage kept in
// `.shem/cloudflare/` in the application's home, so keys outlive a command as on sqlite. Alarms fire only while
// Miniflare runs (a command, or `shem serve`). The launcher the `shem` command finds as `shem-cloudflare/local`
// (its `LocalProvider`, `shem/cli`): `start` gives the Worker's HTTP surface and its stop, or throws an Error saying
// why it could not start (the command's exit 3).
//
// The bundle is made for a Worker (`platform: "neutral"`, as `npm run build` makes src/worker.ts): a Node module that
// a Worker has with `nodejs_compat` stays an import, and any other (`node:sqlite`, `node:child_process`, ...) stops
// the bundle, naming the import and the file that imports it. `shem/cli` in the module is bundled as `Cli.app` alone
// (its `cli/app.js`): the rest of the command line is Node's.
import { randomUUID } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { builtinModules } from "node:module"
import { Transform } from "node:stream"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
/** A stream of the Worker's stdout without Shem's event log lines (`shem-event {...}` at a line's start, ticket 68): a
 *  partial line is passed on at once unless it may be one. */
const MARK = "shem-event {"
const withoutEventLines = () => {
  let rest = ""
  return new Transform({
    transform(chunk, _encoding, done) {
      const lines = (rest + chunk.toString("utf8")).split("\n")
      const last = lines.pop() ?? ""
      const kept = lines.filter((l) => !l.startsWith(MARK)).map((l) => l + "\n")
      const held = MARK.startsWith(last) || last.startsWith(MARK)
      rest = held ? last : ""
      const out = kept.join("") + (held ? "" : last)
      done(null, out === "" ? undefined : out)
    },
    flush(done) { done(null, rest === "" || rest.startsWith(MARK) ? undefined : rest) }
  })
}

/** Whether a line of the runtime's stderr is the runtime's own diagnostic, not the application's: workerd's
 *  `<source>:<line>: warning|info|debug: ...` (its NOSENTRY warnings, ticket 165), which depends on its timing and says
 *  nothing of the command. */
export const runtimeDiagnostic = (line) => /^workerd\/\S+:\d+: (?:warning|info|debug): /.test(line)
/** Where the runtime's own diagnostics go (ticket 165): appended to `.shem/cloudflare-runtime.log` in the application's
 *  home, never the command's stderr, so that cloudflare-local's stderr is memory's. */
export const runtimeLog = (home) => join(home, ".shem", "cloudflare-runtime.log")
/** A stream of the runtime's other stderr lines (an implementation's console.error, a failure that ends the command) as
 *  Shem's own note lines (ticket 79: every stderr line of a command is one of its shapes): `shem: workerd: <line>`, or
 *  with --json `{"shem":"workerd: <line>","kind":"note"}`, as the core's `lineOf` writes them; `json` as the core's
 *  `asksJson`. The runtime's own diagnostics (`diagnostic`) are given to `log` instead, each line as workerd wrote it. */
export const asNotes = (json = (() => { const a = process.argv, end = a.indexOf("--"); return (end === -1 ? a : a.slice(0, end)).includes("--json") })(), { log = () => {}, diagnostic = runtimeDiagnostic } = {}) => {
  let rest = ""
  const note = (l) => (json ? JSON.stringify({ shem: `workerd: ${l}`, kind: "note" }) : `shem: workerd: ${l}`) + "\n"
  const shown = (ls) => {
    const kept = []
    for (const l of ls) { if (l.trim() === "") continue; if (diagnostic(l)) log(l); else kept.push(note(l)) }
    return kept.length === 0 ? undefined : kept.join("")
  }
  return new Transform({
    transform(chunk, _encoding, done) {
      const lines = (rest + chunk.toString("utf8")).split("\n")
      rest = lines.pop() ?? ""
      done(null, shown(lines))
    },
    flush(done) { done(null, shown([rest])) }
  })
}

/** The entry's part that evicts one actor's object (`shem restart <actor> <key>`), its object class `ShemActor`
 *  extending `base` and its Worker `worker` (each a JavaScript expression of the entry; test/evict-cut.mjs gives its own,
 *  which hold a turn's storage on a gate). The object is evicted by `state.abort`, reached through Miniflare's namespace
 *  only. Whether a turn was under way (the object's `turnUnderWay`) is read in the same synchronous step as the abort,
 *  and kept, keyed by the eviction's id, until the Worker reads it once: the abort fails the eviction's own request, so
 *  it cannot answer it. The Map holds only evictions not yet read. This relies on the Worker and the object sharing an
 *  isolate, which holds in Miniflare (cloudflare-local, the only place `shem restart` of one actor exists), decision
 *  708. */
export const evictionEntry = ({ base, worker }) => [
  "const evictions = new Map()",
  `export class ShemActor extends ${base} {`,
  "  constructor(state, env) { super(state, env); this.evictable = state }",
  "  fetch(request) {",
  "    const u = new URL(request.url)",
  `    if (u.pathname !== ${JSON.stringify(EVICT)}) return super.fetch(request)`,
  "    evictions.set(u.searchParams.get(\"id\"), this.turnUnderWay)",
  "    this.evictable.abort(\"evicted by shem restart\")",
  "  }",
  "}",
  `const inner = ${worker}`,
  "export default { ...inner, fetch(request, env, ctx) {",
  "  const u = new URL(request.url)",
  `  if (u.pathname !== ${JSON.stringify(EVICTED)}) return inner.fetch(request, env, ctx)`,
  "  const id = u.searchParams.get(\"id\"), cut = evictions.get(id)",
  "  evictions.delete(id)",
  "  return new Response(JSON.stringify(cut === undefined ? {} : { cut }), { headers: { \"content-type\": \"application/json\" } })",
  "} }"].join("\n")
/** One actor's object, `name` (`<actor>/<key>`), evicted on the Miniflare `mf` running an `evictionEntry` Worker:
 *  `{ cut }`, whether a turn was under way as the object read it in the same synchronous step as its abort. */
export const evictOne = async (mf, name) => {
  const ns = await mf.getDurableObjectNamespace("SHEM")
  const id = randomUUID()
  await ns.get(ns.idFromName(name)).fetch(`https://shem${EVICT}?id=${id}`, { method: "POST", body: "{}" }).then((r) => r.body?.cancel(), () => undefined)
  const found = await (await mf.dispatchFetch(`https://shem${EVICTED}?id=${id}`)).json()
  if (typeof found.cut !== "boolean") throw new Error(`the eviction of ${name} was not seen by its object`)
  return { cut: found.cut }
}

/** The compatibility date and flags of this package's Miniflare tests. */
export const COMPATIBILITY_DATE = "2026-08-01"
/** The path an actor's object takes its eviction on (inside the Worker only: no route of its reaches it). */
const EVICT = "/.shem/evict"
/** The Worker's path for what an eviction found (`{ cut }`, by the eviction's id), read once, by `evict` only: `handle`
 *  refuses it (decision 708). */
const EVICTED = "/.shem/evicted"
export const COMPATIBILITY_FLAGS = ["nodejs_compat", "enable_request_signal"]
/** Node's modules a Worker has with `nodejs_compat` (Cloudflare's list; the rest stop the bundle). */
export const WORKER_NODE_MODULES = new Set(["assert", "assert/strict", "async_hooks", "buffer", "crypto", "diagnostics_channel", "dns", "dns/promises",
  "events", "fs", "fs/promises", "http", "https", "net", "os", "path", "path/posix", "path/win32", "process", "punycode", "querystring", "stream",
  "stream/consumers", "stream/promises", "stream/web", "string_decoder", "timers", "timers/promises", "tls", "url", "util", "util/types", "zlib"])
const builtins = new Set(builtinModules.filter((m) => !m.startsWith("_")))

/** An esbuild plugin: Node's modules a Worker has stay imports (`node:<name>`); any other stops the bundle. */
const workerNode = {
  name: "shem-worker-node",
  setup(build) {
    build.onResolve({ filter: /^(node:)?[a-z_][a-z0-9_/]*$/ }, (args) => {
      const name = args.path.replace(/^node:/, "")
      if (!args.path.startsWith("node:") && !builtins.has(name)) return undefined
      if (WORKER_NODE_MODULES.has(name)) return { path: `node:${name}`, external: true }
      return { errors: [{ text: `node:${name}, which a Worker does not have` }] }
    })
  }
}
/** An esbuild plugin: `shem/cli` (or Shem's own `Cli.js`) bundled as its `cli/app.js`, `Cli.app` alone. */
const cliAppOnly = {
  name: "shem-cli-app-only",
  setup(build) {
    build.onResolve({ filter: /(^shem\/cli$)|([\\/]Cli\.js$)/ }, async (args) => {
      if (args.pluginData?.cliAppOnly) return undefined
      const found = await build.resolve(args.path, { kind: args.kind, importer: args.importer, resolveDir: args.resolveDir, pluginData: { cliAppOnly: true } })
      if (found.errors.length > 0 || !/[\\/]Cli\.(js|ts)$/.test(found.path)) return undefined
      return { path: found.path.replace(/Cli\.(js|ts)$/, "cli/app.$1") }
    })
  }
}

/** A path as a message shows it: relative to the working folder when inside it. */
const shown = (file) => { const r = relative(process.cwd(), file); return r !== "" && !r.startsWith("..") && !isAbsolute(r) ? r : file }
/**
 * `entry` bundled for a Worker into `out` (as `npm run build` makes src/worker.ts): a Node module a Worker has with
 * `nodejs_compat` stays an import, any other stops it, and `shem/cli` is `Cli.app` alone. A bundle that fails throws
 * an Error naming the import and the file that imports it (else `module`). Shared with `deploy cloudflare`
 * (src/deploy.mjs).
 */
export const bundle = async (esbuild, entry, out, module) => {
  try {
    await esbuild.build({ entryPoints: [entry], bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
      outfile: out, external: ["cloudflare:*"], plugins: [workerNode, cliAppOnly], logLevel: "silent" })
  } catch (e) {
    const first = e?.errors?.[0]
    if (first !== undefined) {
      const where = first.location ? `${shown(resolve(first.location.file))}:${first.location.line}` : shown(module)
      throw new Error(`the module cannot be bundled as a Worker: ${where} imports ${first.text}`)
    }
    throw new Error(`the module cannot be bundled as a Worker: ${String(e?.message ?? e).split("\n")[0]}`)
  }
}
/** `hostApp` (src/app-host.ts), which a generated entry imports. */
export const APP_HOST = join(here, "app-host.ts")

/** The Durable Objects' storage backend: SQLite, as the config `deploy cloudflare` writes declares it (`exports`,
 *  `"storage": "sqlite"`), and the only one on Cloudflare's Free plan. */
export const BACKEND = "sqlite"
/** The file in `.shem/cloudflare/` naming the backend that wrote it. */
const MARKER = "backend"
/**
 * The store in `home` (`.shem/cloudflare/`), checked: one written by an earlier cloudflare-local, whose objects were
 * key-value-backed (a folder with files and no marker), or one naming another backend, is refused (an Error with
 * `exitCode` 2), never opened under SQLite-backed objects: a namespace's storage type cannot change once it exists.
 * `mark`: a store that can be used is marked as SQLite's (made if missing).
 */
export const checkStore = (home, { mark = false } = {}) => {
  const store = join(home, ".shem", "cloudflare")
  const marker = join(store, MARKER)
  const used = existsSync(store) && readdirSync(store).length > 0
  const backend = existsSync(marker) ? readFileSync(marker, "utf8").trim() : used ? "key-value" : undefined
  if (backend !== undefined && backend !== BACKEND)
    throw Object.assign(new Error(`${shown(store)} holds Durable Objects stored ${backend === "key-value" ? "key-value-backed, by an earlier cloudflare-local" : `by the ${JSON.stringify(backend)} backend`}, and cloudflare-local now runs them SQLite-backed, as a deploy does; to start fresh, move it aside (mv ${shown(store)} ${shown(store)}.kv), which leaves its actors behind`), { exitCode: 2 })
  if (mark) { mkdirSync(store, { recursive: true }); if (backend === undefined) writeFileSync(marker, `${BACKEND}\n`) }
  return store
}

/**
 * The launcher, with how it imports esbuild and Miniflare (a test gives one that fails, for a missing Miniflare).
 */
export const make = (imports = { esbuild: () => import("esbuild"), miniflare: () => import("miniflare") }) => {
  const tools = async () => {
    let esbuild, Miniflare
    try { esbuild = await imports.esbuild() } catch { throw new Error("esbuild is not installed beside shem-cloudflare (npm install -D esbuild): cloudflare-local bundles the module with it") }
    try { ({ Miniflare } = await imports.miniflare()) } catch { throw new Error("Miniflare is not installed beside shem-cloudflare (npm install -D miniflare): cloudflare-local runs the Worker on it") }
    return { esbuild, Miniflare }
  }
  return {
  // (shem doctor: what start needs, found without bundling or starting anything)
  check: async ({ home } = {}) => {
    await tools()
    if (home !== undefined) checkStore(home)
    return "shem-cloudflare, esbuild and Miniflare installed (the Worker is bundled and started by each command, its Durable Objects SQLite-backed)"
  },
  // (`inspection`: who may use the inspection routes, `serve`'s mode, or `open` for a command in process (decision 496,
  // ticket 413), given to the Worker's `hostApp`; left out, the module's verifier alone)
  start: async ({ module, home, inspection = "module" }) => {
    if (!["open", "module", "off"].includes(inspection)) throw new Error(`cloudflare-local: inspection ${JSON.stringify(inspection)} is not "open", "module" or "off"`)
    const { esbuild, Miniflare } = await tools()
    checkStore(home)
    const work = mkdtempSync(join(tmpdir(), "shem-cloudflare-local-"))
    const done = () => rmSync(work, { recursive: true, force: true })
    const entry = join(work, "entry.mjs")
    writeFileSync(entry, [
      `import application from ${JSON.stringify(module)}`,
      `import { hostApp } from ${JSON.stringify(APP_HOST)}`,
      `const hosted = hostApp(application, { inspection: ${JSON.stringify(inspection)} })`,
      evictionEntry({ base: "hosted.ShemActor", worker: "hosted.worker" }), ""].join("\n"))
    const out = join(work, "worker.mjs")
    try { await bundle(esbuild, entry, out, module) } catch (e) { done(); throw e }
    const store = checkStore(home, { mark: true })
    // (Miniflare's own temporary folder, made in TMPDIR as it starts and removed without waiting at dispose: made in
    // this one, which is removed once disposed; as test/miniflare-temp.mjs does)
    const before = process.env.TMPDIR
    process.env.TMPDIR = work
    let mf
    // (Miniflare's hook on SIGINT and SIGTERM exits 130 and 143 at once; the command's own handling, `serve`'s exit 0
    // on a stop, stops it instead, through `stop`; its hook on the process's exit, which ends workerd, is kept)
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"].map((s) => [s, process.listeners(s)])
    try {
      mf = new Miniflare({
        modules: true, scriptPath: out, modulesRoot: work, compatibilityDate: COMPATIBILITY_DATE, compatibilityFlags: COMPATIBILITY_FLAGS,
        durableObjects: { SHEM: { className: "ShemActor", useSQLite: true } }, durableObjectsPersist: store,
        // (no request.cf: Miniflare would fetch it from the network and cache it in the working folder's .wrangler/)
        cf: false,
        // (the Worker's console: its stdout is the command's stdout, as an implementation's console is on memory, but for
        // the objects' event log lines (ticket 68: what wrangler tail carries from a deployed Worker), which are no
        // command's answer; the runtime's other lines on stderr, each as Shem's own note line, and its own diagnostics
        // in its log, `runtimeLog`, ticket 165)
        handleRuntimeStdio: (stdout, stderr) => { stdout.pipe(withoutEventLines(), { end: false }).pipe(process.stdout, { end: false }); stderr.pipe(asNotes(undefined, { log: (l) => { try { appendFileSync(runtimeLog(home), `${l}\n`) } catch {} } }), { end: false }).pipe(process.stderr, { end: false }) }
      })
    } finally { if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before }
    const unhook = () => { for (const [s, kept] of signals) for (const l of process.listeners(s)) if (!kept.includes(l)) process.off(s, l) }
    unhook()
    try { await mf.ready; unhook() } catch (e) {
      await mf.dispose().catch(() => undefined)
      done()
      throw new Error(`the Worker did not start: ${String(e?.message ?? e).split("\n")[0]}`)
    }
    return {
      store,
      handle: async (request) => {
        if (new URL(request.url).pathname === EVICTED) return new Response(JSON.stringify({ error: `no route ${EVICTED}` }), { status: 404, headers: { "content-type": "application/json" } })
        const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer()
        const r = await mf.dispatchFetch(request.url, { method: request.method, headers: [...request.headers], body, signal: request.signal })
        return new Response(r.body, { status: r.status, statusText: r.statusText, headers: [...r.headers] })
      },
      // (one actor's object evicted: what it had not committed is lost, and it is restored from its storage when next
      // reached; its callers reconnect and hear their calls' real ends. `cut`: whether a turn was under way, as the
      // object read it in the same synchronous step as its abort, decision 708)
      evict: (name) => evictOne(mf, name),
      stop: async () => { await mf.dispose().catch(() => undefined); done() }
    }
  }
  }
}
/** The launcher `shem --provider cloudflare-local` uses. */
export const launcher = make()

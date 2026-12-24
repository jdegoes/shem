// Why a Golem server stopped under a run, read from its log (the coordinator's ruling, 2026-12-23): a server abort
// gives no verdict on the checks it cut off, unlike a check that failed, so golem-server.mjs names it. Golem's G32, an
// agent invoked while it is being deleted, panics in the agent's state actor and aborts the whole server
// (`state_actor.rs:1061`, "Worker state actor for <agent> terminated unexpectedly"; seen on 1.6.4 and 1.6.5, the
// bug package's G32); any other panic is named by its place and message.
//   node scripts/server-abort.mjs --check    (the offline cases)
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "")
/** The last panic in `text` (a server log, or its tail): `{ gap, at, message, agent }`, `gap` "G32" for G32's panic,
 *  or undefined if the log holds none. */
export const abortOf = (text) => {
  const lines = strip(text).split("\n")
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /thread '[^']*'(?: \(\d+\))? panicked at ([^\s]+):\s*$/.exec(lines[i].trim())
    if (!m) continue
    const message = (lines[i + 1] ?? "").trim()
    const g32 = /state_actor\.rs:1061/.test(m[1]) && /^Worker state actor for (.+) terminated unexpectedly$/.exec(message)
    return { gap: g32 ? "G32" : undefined, at: m[1], message, agent: g32 ? g32[1] : undefined }
  }
  return undefined
}
/** The line golem-server.mjs says for a server that exited under the command. */
export const abortLine = (text, exit) => {
  const a = abortOf(text)
  if (a === undefined) return `not ok - golem-server-exited: the Golem server exited (${exit}) while the command ran, no panic in its log: the checks it cut off have no verdict`
  if (a.gap === "G32") return `not ok - golem-server-aborted: the Golem server aborted (G32's panic, ${a.at}: "${a.message}"): the checks it cut off have no verdict`
  return `not ok - golem-server-aborted: the Golem server aborted (a panic at ${a.at}: "${a.message}"): the checks it cut off have no verdict`
}
if (process.argv[2] === "--check") {
  const g32 = `  2026-12-23T20:10:55.744831Z DEBUG golem_worker_executor::services::rpc::direct: Local direct agent invoke\n    at golem-worker-executor/src/services/rpc/direct.rs:803\n\n\x1b[2mthread 'tokio-rt-worker' (268802696) panicked at golem-worker-executor/src/worker/state_actor.rs:1061:13:\nWorker state actor for 01a2/01a2/ShemInbox("pool-3-5") terminated unexpectedly\nnote: run with \`RUST_BACKTRACE=1\` environment variable to display a backtrace\n`
  const other = "  2026-12-23T20:10:55Z INFO x\nthread 'main' panicked at golem-shard-manager/src/lease.rs:88:5:\npersisting the shard lease state timed out after 4s\n"
  const cases = [
    ["G32's panic named, its agent read", abortOf(g32)?.gap === "G32" && abortOf(g32)?.agent === '01a2/01a2/ShemInbox("pool-3-5")' && abortLine(g32, "SIGABRT").includes("G32's panic")],
    ["another panic named by its place, not G32", abortOf(other)?.gap === undefined && abortLine(other, "SIGABRT").includes("lease.rs:88:5") && !abortLine(other, "SIGABRT").includes("G32")],
    ["no panic: an exit said as such", abortOf("  2026-12-23T20:10:55Z INFO shutting down\n") === undefined && abortLine("", 1).startsWith("not ok - golem-server-exited")],
    ["the last of two panics", abortOf(other + g32)?.gap === "G32" && abortOf(g32 + other)?.gap === undefined],
  ]
  let bad = 0
  for (const [name, ok] of cases) { if (!ok) bad++; console.log(`${ok ? "ok" : "not ok"} - server-abort: ${name}`) }
  process.exit(bad ? 1 : 0)
}

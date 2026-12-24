// The processes a test file spawns that must not outlive it (a `shem serve`, a `shem dev`): each in a registry from its
// spawn to its exit, stopped on every exit path.
//
// - `scopedChild` spawns one as a resource (`Effect.acquireRelease`): the scope's close stops it (SIGTERM, then SIGKILL
//   if it is not gone within `grace` ms) and waits for its exit, whether the test passed, failed an assertion, timed
//   out or was interrupted. Its acquisition is the spawn alone, so a child that never gets ready is still released.
// - The backstop, for what no scope closes (the file's own `process.exit`, a signal): on this process's `exit`, and on
//   SIGINT, SIGTERM and SIGHUP (then exit 130, 143, 129), every child still registered is sent SIGKILL.
// - `withChildren` runs an async test body over a scope: the `spawn` it is given is `scopedChild` in that scope, which
//   closes however the body ends (its promise settled, an assertion thrown, the fiber interrupted); then `noneLeft`.
//   `runWithChildren` runs that as the file's program (exit 0 or 1).
// - `noneLeft` checks, at the file's end, that the registry is empty and that `ps` finds none of the pids it ever held.
//
// Spawned with `detached: false`, so each stays in the file's process group, which the runner (test/run-file.mjs)
// kills when the file ends, and where it fails the file if a `bin/shem.mjs` process is still alive.
import { type ChildProcess, type SpawnOptions, spawn, spawnSync } from "node:child_process"
import { Cause, Effect, Exit, Scope } from "effect"

const live = new Map<number, ChildProcess>()
const ever: Array<number> = []

const killAll = (signal: NodeJS.Signals) => { for (const child of live.values()) try { child.kill(signal) } catch {} }
process.on("exit", () => killAll("SIGKILL"))
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const)
  process.on(signal, () => { killAll("SIGKILL"); process.exit(code) })

/** `spawn`, registered until the child exits. */
export const spawnChild = (command: string, args: ReadonlyArray<string>, options: SpawnOptions = {}): ChildProcess => {
  const child = spawn(command, args, { ...options, detached: false })
  if (child.pid !== undefined) {
    const pid = child.pid
    live.set(pid, child)
    ever.push(pid)
    child.on("exit", () => { live.delete(pid) })
  }
  return child
}

/** Whether the child has exited (its exit event seen). */
const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null

/** Stop a child: SIGTERM, SIGKILL after `grace` ms, and wait for its exit. */
export const stopChild = (child: ChildProcess, grace = 10_000): Effect.Effect<void> => Effect.callback<void>((resume) => {
  if (exited(child) || child.pid === undefined) return resume(Effect.void)
  const timer = setTimeout(() => { try { child.kill("SIGKILL") } catch {} }, grace)
  child.once("exit", () => { clearTimeout(timer); resume(Effect.void) })
  try { child.kill("SIGTERM") } catch {}
})

/** `spawnChild` as a resource of the scope: stopped (and waited for) when the scope closes, however it closes. */
export const scopedChild = (command: string, args: ReadonlyArray<string>, options: SpawnOptions = {}, grace?: number): Effect.Effect<ChildProcess, never, Scope.Scope> =>
  Effect.acquireRelease(Effect.sync(() => spawnChild(command, args, options)), (child) => stopChild(child, grace))

/** The pids of those `ever` that `ps` finds alive (not zombies). */
const alive = (pids: ReadonlyArray<number>): Array<number> => {
  if (pids.length === 0) return []
  const r = spawnSync("ps", ["-o", "pid=,stat=", "-p", pids.join(",")], { encoding: "utf8" })
  return (r.stdout ?? "").split("\n").map((l) => l.trim().split(/\s+/)).filter(([pid, stat]) => pid && stat && !stat.startsWith("Z")).map(([pid]) => Number(pid))
}

/** Fails unless every child spawned here has exited: the registry empty, and none of their pids alive. */
export const noneLeft: Effect.Effect<void, Error> = Effect.suspend(() => {
  const registered = [...live.keys()], running = alive(ever)
  return registered.length === 0 && running.length === 0 ? Effect.void
    : Effect.fail(new Error(`spawned processes outlive their test: registered ${JSON.stringify(registered)}, alive ${JSON.stringify(running)}`))
})

/** Spawn into the given scope (the `spawn` `withChildren` gives its body). */
export type Spawn = (command: string, args: ReadonlyArray<string>, options?: SpawnOptions) => ChildProcess

/** An async test body whose `spawn`ed children are resources of one scope: all stopped and waited for when the body
 *  ends, however it ends; then `noneLeft`. */
export const withChildren = <A>(body: (spawn: Spawn) => Promise<A>): Effect.Effect<A, unknown> =>
  Effect.scoped(Effect.gen(function* () {
    const scope = yield* Effect.scope
    const spawnIn: Spawn = (command, args, options) => Effect.runSync(Scope.provide(scope)(scopedChild(command, args, options)))
    return yield* Effect.tryPromise({ try: () => body(spawnIn), catch: (e) => e })
  })).pipe(Effect.tap(() => noneLeft))

/** `withChildren(body)` as the file's program: exit 0 once it passed and left no child, else print why and exit 1. Why
 *  is the cause in full (`Cause.pretty`: the error's message and stack); printed as it is, Node showed the cause's
 *  object, the error inside it as `[Error]`, and a failure said nothing (test/children-failure.ts checks it). */
export const runWithChildren = (body: (spawn: Spawn) => Promise<unknown>): void => {
  void Effect.runPromiseExit(withChildren(body)).then((exit) => {
    if (Exit.isSuccess(exit)) process.exit(0)
    console.error(Cause.pretty(exit.cause))
    process.exit(1)
  })
}

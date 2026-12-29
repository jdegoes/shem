// Workspaces and tools. A Workspace actor (files and a shell) hosted with the
// in-memory adapter (just-bash, as Flue's virtual sandbox); its methods used
// directly and as Effect AI tools; Shem functions as an Effect AI toolkit.
// The expected type errors at the end must fail for the reasons given.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema, Stream } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Http, Model, ShemProvider, Workspace } from "../src/shem/index.js"
import * as WorkspaceLocal from "../src/shem/WorkspaceLocal.js"
import * as WorkspaceRemote from "../src/shem/WorkspaceRemote.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"
import { Bash } from "just-bash"
import { hostRm, rmCommand, StrictFs } from "../src/shem/internal/strict-fs.js"
import { tempDir } from "./temp.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("workspace")

const ok = (name: string) => console.log(`ok - ${name}`)

const Price = Fn.define("price", { description: "Price an item", argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unknown item") })
const price = Fn.implement(Price)(({ item }) => (item === "tea" ? Effect.succeed(3) : Effect.fail("unknown item" as const)))

const env = Layer.mergeAll(ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer)), price)
  .pipe(Layer.provideMerge(ShemProvider.memory))

const results = <A>(s: Stream.Stream<{ readonly result: A }, unknown, unknown>) =>
  Effect.map(Stream.runCollect(s as Stream.Stream<{ readonly result: A }>), (xs) => Array.from(xs, (x) => x.result))

const program = Effect.gen(function* () {
  // W1. A workspace: upload initial files, read, edit, list, run commands.
  const ws = yield* Actor.create(Workspace.Workspace)({ name: "w1" })
  yield* ws.upload({ files: { "notes/a.txt": "one\ntwo\nthree\n", "README.md": "# Demo" } })
  assert.equal(yield* ws.read({ path: "README.md" }), "# Demo")
  yield* ws.edit({ path: "README.md", old: "Demo", new: "Shem" })
  assert.equal(yield* ws.read({ path: "README.md" }), "# Shem")
  assert.deepEqual(yield* ws.list({ path: "notes" }), ["a.txt"])
  const r = yield* ws.exec({ command: "cat notes/a.txt | wc -l && echo done > out.txt" })
  assert.deepEqual([r.stdout.trim().split("\n")[0]!.trim(), r.code], ["3", 0])
  assert.equal(yield* ws.read({ path: "out.txt" }), "done\n")
  assert.equal(yield* Effect.flip(ws.read({ path: "missing" })), "not found")
  assert.equal(yield* Effect.flip(ws.edit({ path: "README.md", old: "zzz", new: "x" })), "no match")
  const other = yield* Actor.create(Workspace.Workspace)({ name: "w2" })
  assert.equal(yield* Effect.flip(other.read({ path: "README.md" })), "not found") // workspaces are separate
  ok("W1 workspace: upload, read, edit, list, exec over the in-memory adapter")

  // W2. Its methods as tools bound to it (upload excluded, streams left out), as an Effect AI toolkit.
  const tools = Fn.toolkit(...Actor.tools(Workspace.Workspace)(Actor.idOf(ws), { exclude: ["upload"] }))
  const tk = yield* Effect.provide(tools.toolkit, tools.handlers)
  assert.deepEqual(Object.keys(tk.tools).sort(), ["edit", "exec", "list", "read", "write"])
  assert.deepEqual(yield* results(yield* tk.handle("read", { path: "README.md" })), ["# Shem"])
  ok("W2 an actor's methods as Effect AI tools")

  // W3. Shem functions as an Effect AI toolkit (with a method tool, one list); failures go back to the model.
  const fns = Fn.toolkit(Price, Actor.tool(Workspace.Workspace.methods.read, { to: Actor.idOf(ws), name: "readFile" }))
  const ft = yield* Effect.provide(fns.toolkit, fns.handlers)
  assert.deepEqual(yield* results(yield* ft.handle("price", { item: "tea" })), [3])
  assert.deepEqual(yield* results(yield* ft.handle("price", { item: "gold" })), ["unknown item"])
  assert.equal(ft.tools.price.description, "Price an item")
  assert.deepEqual(yield* results(yield* ft.handle("readFile", { path: "README.md" })), ["# Shem"])
  ok("W3 Shem functions and method tools as one Effect AI toolkit")
})

// W4. The local-directory adapter: real files and a real shell, durable across a restart.
const root = tempDir(join(tmpdir(), "shem-ws-"))
const db = join(root, "shem.db")
const boot = ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceLocal.layer(join(root, "workspaces"))),
  Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(db)))
const local = Effect.gen(function* () {
  yield* Effect.gen(function* () {
    const ws = Actor.client(Workspace.Workspace)({ name: "repo" })
    yield* ws.upload({ files: { "src/a.txt": "alpha" } })
    assert.deepEqual(yield* ws.exec({ command: "cat src/a.txt && echo oops >&2 && exit 3" }), { stdout: "alpha", stderr: "oops\n", code: 3 })
  }).pipe(Effect.provide(boot))
  // a new provider over the same store and root: the files are still there
  yield* Effect.gen(function* () {
    const ws = Actor.client(Workspace.Workspace)({ name: "repo" })
    yield* ws.edit({ path: "src/a.txt", old: "alpha", new: "beta" })
    assert.equal(yield* ws.read({ path: "src/a.txt" }), "beta")
    assert.deepEqual(yield* ws.list({ path: "src" }), ["a.txt"])
    assert.equal(yield* Effect.flip(ws.read({ path: "nope.txt" })), "not found")
    assert.ok(Exit.isFailure(yield* Effect.exit(ws.read({ path: "../../etc/passwd" }))), "a path may not leave its workspace")
  }).pipe(Effect.provide(boot))
  ok("W4 the local-directory adapter: files and shell on disk, durable across a restart, confined to the workspace")
})

// W5. A workspace whose files are its state (Workspace.files): no adapter, every provider;
// a harness reads and writes through it.
const writer = Model.scripted((a) => a.messages.some((m) => m.role === "tool")
  ? { text: "written" }
  : { text: "", calls: [{ id: "w1", name: "write", params: { path: "notes/todo.md", content: "- ship" } }] })
const inState = Effect.gen(function* () {
  const ws = yield* Actor.create(Workspace.Workspace)({ name: "state" })
  yield* ws.upload({ files: { "./a.txt": "alpha", "src/b.ts": "b" } })
  yield* ws.edit({ path: "a.txt", old: "alpha", new: "beta" })
  assert.deepEqual([yield* ws.read({ path: "/a.txt" }), yield* ws.list({ path: "" }), yield* ws.list({ path: "src" })], ["beta", ["a.txt", "src"], ["b.ts"]])
  assert.equal(yield* Effect.flip(ws.edit({ path: "a.txt", old: "zzz", new: "" })), "no match")
  assert.equal((yield* ws.exec({ command: "ls" })).code, 127)
  const h = yield* Actor.create(Harness.Harness)({ instructions: "Write.", workspace: Actor.idOf(ws) })
  assert.equal((yield* Ch.runDrain(h.prompt({ text: "Note it." }))).text, "written")
  assert.equal(yield* ws.read({ path: "notes/todo.md" }), "- ship")
  ok("W5 a workspace whose files are its state: no adapter, any provider; a harness writes through it")
}).pipe(Effect.provide(Layer.mergeAll(ShemProvider.host(Workspace.files), ShemProvider.host(Harness.loop()).pipe(Layer.provide(writer))).pipe(Layer.provideMerge(ShemProvider.memory))))

// W6. The same rules on every workspace implementation: concurrent edits all land,
// replacements are text, paths are relative to the workspace, listings agree.
const conformance = (label: string) => Effect.gen(function* () {
  const ws = yield* Actor.create(Workspace.Workspace)({ name: `conf-${label}` })
  yield* ws.write({ path: "/t.txt", content: "A B C D" })
  yield* Effect.all([["A", "1"], ["B", "2"], ["C", "3"], ["D", "4"]].map(([o, n]) => ws.edit({ path: "t.txt", old: o!, new: n! })), { concurrency: "unbounded" })
  assert.equal(yield* ws.read({ path: "t.txt" }), "1 2 3 4", label)
  yield* ws.write({ path: "p.txt", content: "price: 5" })
  yield* ws.edit({ path: "p.txt", old: "5", new: "$&0 ($')" })
  assert.equal(yield* ws.read({ path: "p.txt" }), "price: $&0 ($')", label)
  yield* ws.upload({ files: { ".env": "x", "d/a.txt": "a", "..foo": "legal" } })
  assert.deepEqual(yield* ws.list({ path: "" }), ["..foo", ".env", "d", "p.txt", "t.txt"], label)
  assert.deepEqual(yield* ws.list({ path: "t.txt" }), [], label)
  assert.equal(yield* ws.read({ path: "d/../t.txt" }), "1 2 3 4", label)
  assert.ok(Exit.isFailure(yield* Effect.exit(ws.read({ path: "../../outside" }))), label)
})
// a sandbox elsewhere: a local adapter served over HTTP (in-process here: its fetch is the handler)
// (behind HMAC verification, each request signed by the client)
const signing = { header: "x-signature", secret: "box-secret", prefix: "sha256=" }
const boxHandler = Effect.map(Effect.provide(WorkspaceRemote.handler, WorkspaceLocal.layer(join(root, "remote"))), Http.verified(Http.hmacSha256(signing)))
const remoteSandbox = Layer.unwrap(Effect.map(boxHandler,
  (handle) => WorkspaceRemote.layer("http://box.test", { fetch: (input, init) => handle(new Request(input as string, init)), headers: Http.signHmacSha256(signing) })))
const unsignedSandbox = Layer.unwrap(Effect.map(boxHandler,
  (handle) => WorkspaceRemote.layer("http://box.test", { fetch: (input, init) => handle(new Request(input as string, init)) })))
const confEnv = (adapter: "memory" | "local" | "files" | "remote") => (adapter === "files"
  ? ShemProvider.host(Workspace.files)
  : ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(adapter === "memory" ? WorkspaceMemory.layer : adapter === "remote" ? remoteSandbox : WorkspaceLocal.layer(join(root, "conf"))))
).pipe(Layer.provideMerge(ShemProvider.memory))
const sameRules = Effect.gen(function* () {
  for (const adapter of ["memory", "local", "files", "remote"] as const) yield* conformance(adapter).pipe(Effect.provide(confEnv(adapter)))
  // a remote sandbox: a real shell, and interrupting a command (through HTTP) kills it
  yield* Effect.gen(function* () {
    const ws = yield* Actor.create(Workspace.Workspace)({ name: "conf-remote-only" })
    assert.deepEqual(yield* ws.exec({ command: "echo hi" }), { stdout: "hi\n", stderr: "", code: 0 })
    yield* Effect.exit(Effect.timeout(ws.exec({ command: "sleep 1; echo done > marker" }), "100 millis"))
    yield* Effect.sleep("1200 millis")
    assert.equal(yield* Effect.flip(ws.read({ path: "marker" })), "not found")
  }).pipe(Effect.provide(confEnv("remote")))
  // a client that does not sign is refused (a defect: the endpoint answered 401)
  yield* Effect.gen(function* () {
    const ws = yield* Actor.create(Workspace.Workspace)({ name: "unsigned" })
    assert.ok(Exit.isFailure(yield* Effect.exit(ws.exec({ command: "echo hi" }))))
  }).pipe(Effect.provide(ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(unsignedSandbox), Layer.provideMerge(ShemProvider.memory))))
  // the local adapter: links may not lead out; commands get no input and die with their call
  yield* Effect.gen(function* () {
    const ws = yield* Actor.create(Workspace.Workspace)({ name: "conf-local-only" })
    yield* ws.exec({ command: "ln -s / root" })
    assert.ok(Exit.isFailure(yield* Effect.exit(ws.read({ path: "root/etc/hosts" }))), "a link may not lead out")
    assert.equal((yield* ws.exec({ command: "cat" })).code, 0)                     // stdin is closed: cat ends
    yield* Effect.exit(Effect.timeout(ws.exec({ command: "sleep 1; echo done > marker" }), "100 millis"))
    yield* Effect.sleep("1200 millis")
    assert.equal(yield* Effect.flip(ws.read({ path: "marker" })), "not found")    // killed when interrupted
  }).pipe(Effect.provide(confEnv("local")))
  ok("W6 every workspace implementation (memory, local, in state, remote over HTTP): concurrent edits land, replacements are text, paths and listings agree")
})

// W7. Commands fail where sh's do, on WorkspaceMemory as on WorkspaceLocal: a redirection into a missing directory,
// under a file, into a read-only file or directory, `..` after a missing directory, `rm -f` in a read-only directory
// (each with status non-zero, nothing written, the script going on). And `rm -f` of an operand under a file answers
// as the host's `rm`: both flavors run here, whatever the host, through the one switch point (`hostRm`).
const shellRules = Effect.gen(function* () {
  const script = [
    "mkdir d ro; printf old > f; printf old > ro/x; printf old > rof; chmod a-w ro rof",
    "echo x > nodir/f; echo \"a $?\"", "echo x > f/g; echo \"b $?\"", "echo x > rof; echo \"c $?\"", "echo x >> ro/new; echo \"d $?\"",
    "echo x > nodir/../g; echo \"e $?\"", "rm -f ro/x; echo \"f $?\"", "mkdir -p ro/sub; echo \"g $?\"", "echo x 2> d/y; echo \"h $?\"",
    "cat rof ro/x; chmod -R u+w ."
  ].join("\n")
  const run = (adapter: "memory" | "local") => Effect.gen(function* () {
    const ws = yield* Actor.create(Workspace.Workspace)({ name: `w7-${adapter}` })
    const r = yield* ws.exec({ command: script })
    return { stdout: r.stdout, tree: yield* ws.list({ path: "/" }), d: yield* ws.list({ path: "d" }) }
  }).pipe(Effect.provide(confEnv(adapter)))
  const memory = yield* run("memory"), onDisk = yield* run("local")
  const asRoot = typeof process.geteuid === "function" && process.geteuid() === 0
  if (!asRoot) assert.equal(memory.stdout, "a 1\nb 1\nc 1\nd 1\ne 1\nf 1\ng 1\nx\nh 0\noldold")
  assert.deepEqual(memory, onDisk)
  assert.deepEqual([hostRm("darwin"), hostRm("freebsd"), hostRm("linux"), hostRm("win32")], ["bsd", "bsd", "gnu", "gnu"])
  for (const flavor of ["bsd", "gnu"] as const) {
    const bash = new Bash({ fs: new StrictFs(), cwd: "/", customCommands: [rmCommand(flavor)] })
    const r = yield* Effect.promise(() => bash.exec("printf x > /f; rm -f /f/x; echo \"$?\"; rm -rf /f/x; echo \"$?\"; rm /f/x; echo \"$?\""))
    assert.equal(r.stdout, flavor === "bsd" ? "1\n0\n1\n" : "0\n0\n1\n", flavor)
  }
  ok("W7 commands fail where sh's do on WorkspaceMemory as on WorkspaceLocal (redirections, modes, `..`); rm -f under a file as the host's rm, both flavors")
})

Effect.runPromise(program.pipe(Effect.provide(env), Effect.andThen(local), Effect.andThen(inState), Effect.andThen(sameRules), Effect.andThen(shellRules))).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })

// ---- Type-only checks (never run).
export const typeOnly = () => {
  // @ts-expect-error the workspace needs the sandbox functions (an adapter)
  Effect.runPromise(Actor.create(Workspace.Workspace)({ name: "x" }).pipe(Effect.provide(ShemProvider.host(Workspace.sandboxed).pipe(Layer.provideMerge(ShemProvider.memory)))))
  // @ts-expect-error the function toolkit's handlers need price available
  Effect.runPromise(Effect.provide(Fn.toolkit(Price).toolkit, Fn.toolkit(Price).handlers))
  // @ts-expect-error a tool name is used twice (a requirement of the handlers no Layer provides)
  const twice: Layer.Layer<any, never, ShemProvider.ShemProvider | Fn.Available<"price", any>> = Fn.toolkit(Price, Actor.tool(Workspace.Workspace.methods.read, { name: "price" })).handlers
  void twice
  return Effect.map(Actor.create(Workspace.Workspace)({ name: "x" }), (ws) =>
    // @ts-expect-error only methods can be excluded
    Actor.tools(Workspace.Workspace)(Actor.idOf(ws), { exclude: ["nope"] }))
}

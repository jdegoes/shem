// `shem check [--providers <list>] -- <command...>` (ticket 74, src/shem/cli/check.ts): one command run on each
// provider, each a fresh instance, and the verdict: agreement with the common output (exit 0, whatever the command's
// own exit), or the providers grouped and each differing part shown (exit 1); values that differ by nature
// normalized; notes shown, not compared; --json; every refusal (exit 2); a provider that cannot start (exit 3, the
// others still reported); fresh instances; --keep; help. In process over test/cli-app-without-provider.ts (`Cli.run`
// with test services, test/cli-capture.ts), a provider package's launcher given as a stub (a divergent provider, one
// whose tool is missing, one that never starts), and bin/shem.mjs once, spawned through test/children.ts, for the
// command line's own `--`. cloudflare-local is checked for real in shem-cloudflare's test/cli-local.mjs (CLI-CF6),
// golem-local's refusal in shem-golem's scripts/cli-local.mjs (CLI-GL4).
import assert from "node:assert/strict"
import { existsSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { Effect } from "effect"
import * as Cli from "../src/shem/Cli.js"
import { comparedStderr, diff, normalize, withSharedSeed } from "../src/shem/cli/check.js"
import { captured, type Captured, type CaptureOptions } from "./cli-capture.js"
import { runWithChildren } from "./children.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)
const root = resolve(".")
const bin = join(root, "bin", "shem.mjs")
const appPath = join(root, "dist", "test", "cli-app-without-provider.js")
const withProvider = join(root, "dist", "test", "cli-app.js")
// (check's fresh folders go under the system's temporary folder: this file's own, so what is left behind shows)
const scratch = tempDir(join(process.env.TMPDIR ?? "/tmp", "shem-check-test-"))
process.env.TMPDIR = scratch
const leftBehind = () => readdirSync(scratch).filter((f) => f.startsWith("shem-check-"))

type Launcher = Cli.LocalProvider
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })
/** A provider that answers every request with 3: it disagrees with memory on purpose. */
const divergent: Launcher = { start: async () => ({ handle: async () => json(3), stop: async () => {}, store: null }) }
const missing: Launcher = { start: async () => { throw new Error("Miniflare is not installed (npm install miniflare)") } }
const never: Launcher = { start: () => new Promise(() => {}) }
const launchers = (cloudflare: Launcher | undefined, golem: Launcher | undefined) => async (name: "cloudflare-local" | "golem-local") => {
  if (name === "cloudflare-local" && cloudflare !== undefined) return cloudflare
  if (name === "golem-local" && golem !== undefined) return golem
  throw new Error(`the ${name === "cloudflare-local" ? "shem-cloudflare" : "shem-golem"} package is not installed beside the application (npm install ${name === "cloudflare-local" ? "shem-cloudflare" : "shem-golem"})`)
}
const check = (args: ReadonlyArray<string>, options: CaptureOptions & { readonly cloudflare?: Launcher; readonly golem?: Launcher } = {}): Promise<Captured> =>
  Effect.runPromise(captured(["check", ...args], options).pipe(
    options.cloudflare === undefined && options.golem === undefined ? (e) => e : Effect.provideService(Cli.Launchers, launchers(options.cloudflare, options.golem) as never)))
const at = (args: ReadonlyArray<string>, command: ReadonlyArray<string>, options?: Parameters<typeof check>[1]) => check(["--app", appPath, ...args, "--", ...command], options)
const expect = (got: Captured, code: number, what: string) =>
  assert.equal(got.code, code, `${what}: exit ${got.code} (stdout ${JSON.stringify(got.out)}, stderr ${JSON.stringify(got.err)})`)
const usage = (got: Captured, err: RegExp, what: string) => {
  expect(got, 2, what)
  assert.deepEqual(got.out, [], `${what}: nothing on stdout`)
  assert.match(got.err.join("\n"), err, `${what}: stderr`)
}
const verdict = (r: Captured) => JSON.parse(r.out.join("\n")) as {
  command: Array<string>; agree: boolean; differ: Array<string>
  runs: Array<{ provider: string; exit: number; stdout: string; stderr: string; ms: number; kept?: string }>
  groups: Array<{ providers: Array<string>; exit: number; stdout: string; stderr: string }>
  failed: Array<{ provider: string; error: string }>
}

/** CHECK12, which runs alone under SHEM_CHECK_ONLY (its mutants' runs, test/end-status-mutants.mjs). */
const check12 = async () => {
  // ---------------------------------------------------------------- CHECK12 a crash's log is shown, not compared
  // (decision 636: a crashed implementation's report is a shem: line only where the host is in process, memory and
  // SQLite; Cloudflare's and Golem's are the runtime's. Only those lines are dropped from what is compared; every other
  // stderr line, and all of stdout, still is)
  const crashLine = "shem: error: parse: a defect; its call ends interrupted: Error: lists are not parsed"
  const crashJson = JSON.stringify({ shem: "error: parse: a defect; its call ends interrupted: Error: lists are not parsed", kind: "note" })
  assert.equal(comparedStderr(`${crashLine}\n${crashLine}`), comparedStderr(""), "the crash logs dropped")
  assert.equal(comparedStderr(crashJson), comparedStderr(""), "and their --json form")
  assert.equal(comparedStderr(`shem: unreachable: x\n${crashLine}`), comparedStderr("shem: unreachable: x"), "beside other lines")
  // (an actor's handler's crash is the same report, its actor and method first, decision 636: one pattern drops both)
  const actorLine = "shem: error: bomb/arg: explode: a defect; its call ends interrupted: Error: explode on purpose"
  assert.equal(comparedStderr(actorLine), comparedStderr(""), "an actor's crash log dropped")
  assert.equal(comparedStderr(JSON.stringify({ shem: actorLine.slice(6), kind: "note" })), comparedStderr(""), "and its --json form")
  for (const other of ["shem: error: bomb/arg:: a handler crashed: Error: x", "shem: error: bomb/arg: explode: a handler crashed: Error: x", "shem: error: bomb/arg: explode: a defect: Error: x",
    "shem: warning: bomb/arg: explode: a defect; its call ends interrupted: Error: x", "shem: error: parse: a defect: Error: x", "shem: unreachable: x", "an application's own line", `x ${crashLine}`])
    assert.notEqual(comparedStderr(other), comparedStderr(""), `any other stderr line is compared: ${other}`)
  assert.equal(normalize(crashLine, "").stdout, crashLine, "on stdout such a line is compared (stdout differing still differs: CHECK2)")
  ok("CHECK12 a crashed implementation's log line (decision 636's report, text or --json) or an actor handler's (the same report) is shown and not compared; any other stderr line, and stdout, still differ")
}
/** CHECK13, which runs alone under SHEM_CHECK_ONLY too (its mutant's run, test/end-status-mutants.mjs). */
const check13 = async () => {
  // ---------------------------------------------------------------- CHECK13 try without --seed: one seed, shared
  // (try picks a fresh seed on each run, and its report says it: run as given on each provider, the reports could never
  // agree, though users run check -- try just so; check picks one and gives it to every provider, and says it)
  const tried = await at([], ["try", "fn/greet", "--count", "3", "--json"])
  expect(tried, 0, "check -- try without --seed: one seed for every provider")
  assert.equal(tried.out[0], "agree: memory, sqlite (exit 0)", `check -- try without --seed: one seed for every provider, so they agree: ${tried.out.join(" | ")}`)
  const seed = JSON.parse(tried.out[1]!).seed as number
  assert.deepEqual(tried.err, [`shem: note: try's seed ${seed}, the same on every provider (give --seed to choose it)`], "the seed said in a note, the one each report carries")
  const asJson = verdict(await check(["--app", appPath, "--json", "--", "try", "fn/greet", "--count", "2", "--json"]))
  assert.equal(asJson.agree, true, "--json: they agree")
  assert.deepEqual(asJson.command.slice(0, 3), ["try", "--seed", String(JSON.parse(asJson.runs[0]!.stdout).seed)], "--json: the command run carries the seed")
  for (const given of [["--seed", "7"], ["--seed=7"]]) {
    const r = await at([], ["try", "fn/greet", ...given, "--count", "2", "--json"])
    assert.equal(r.out[0], "agree: memory, sqlite (exit 0)")
    assert.equal(JSON.parse(r.out[1]!).seed, 7, `${given.join(" ")}: its own seed`)
    assert.deepEqual(r.err, [], `${given.join(" ")}: no note`)
  }
  assert.deepEqual(withSharedSeed(["call", "fn/greet", "--seed", "x"], 5), { command: ["call", "fn/greet", "--seed", "x"] }, "another command: as given")
  assert.deepEqual(withSharedSeed(["try", "fn/greet"], 5), { command: ["try", "--seed", "5", "fn/greet"], seed: 5 })
  ok("CHECK13 check -- try without --seed: check picks one seed, gives it to every provider (they agree) and says it in a note and in --json's command; a try given --seed, and any other command, run as given")
}
/** `SHEM_CHECK_ONLY=<check>[,<check>]`: only those checks, each of which runs alone with no other check's assertions; a
 *  check that cannot is refused by name. */
const only = process.env.SHEM_CHECK_ONLY?.split(",")
const alone: Record<string, () => Promise<void>> = { CHECK12: check12, CHECK13: check13 }

runWithChildren(async (spawn) => {
  if (only !== undefined) {
    for (const id of only) {
      const run = alone[id]
      if (run === undefined) throw new Error(`SHEM_CHECK_ONLY: ${id} does not run alone (only ${Object.keys(alone).join(", ")} do)`)
      await run()
    }
    return
  }
  // ---------------------------------------------------------------- CHECK1 agreement (criterion 1)
  const added = await at(["--providers", "memory,sqlite"], ["call", "counter", '{"start":0}', "add", "by:=2"])
  expect(added, 0, "a call every provider answers alike")
  assert.deepEqual(added.out, ["agree: memory, sqlite (exit 0)", "2"])
  assert.deepEqual(added.err, [])
  const failing = await at([], ["call", "counter", '{"start":0}', "fail"])
  expect(failing, 0, "a call that fails alike: check agrees, whatever the call's own exit")
  assert.deepEqual(failing.out, ["agree: memory, sqlite (exit 1)", "stderr:", '{"error":"nope"}'], "the default providers, memory and sqlite; the common stderr")
  const tried = await at([], ["try", "fn/greet", "--seed", "7", "--count", "5", "--json"])
  expect(tried, 0, "check -- try: the same generated calls on each provider (no confirmation on check's fresh store)")
  assert.equal(tried.out[0], "agree: memory, sqlite (exit 0)")
  assert.equal(JSON.parse(tried.out[1]!).seed, 7)
  const spawned = await new Promise<{ code: number | null; out: string }>((done) => {
    const child = spawn(process.execPath, [bin, "check", "--app", appPath, "--", "try", "fn/greet", "--seed", "7", "--count", "3", "--json"], { cwd: root, env: { PATH: process.env.PATH ?? "", TMPDIR: scratch } })
    let out = ""
    child.stdout!.on("data", (b) => { out += b })
    child.on("close", (code) => done({ code, out }))
  })
  assert.equal(spawned.code, 0, spawned.out)
  const [first, report] = spawned.out.split("\n")
  assert.deepEqual([first, JSON.parse(report!).seed], ["agree: memory, sqlite (exit 0)", 7], "bin/shem.mjs: everything after -- is the command (its --json try's)")
  ok("CHECK1 a call every provider answers alike: agree with the common stdout (and stderr), exit 0 whatever the call's own exit; default memory,sqlite; check -- try; -- on the real command line")

  // ---------------------------------------------------------------- CHECK2 a divergent provider (criterion 2)
  const differs = await at(["--providers", "memory,sqlite,cloudflare-local"], ["call", "counter", '{"start":0}', "add", "by:=2"], { cloudflare: divergent })
  expect(differs, 1, "a divergent provider")
  assert.deepEqual(differs.out, ["differ: stdout", "memory, sqlite    exit 0", "cloudflare-local  exit 0",
    "--- stdout: memory, sqlite", "+++ stdout: cloudflare-local", "-2", "+3"])
  const all = await at(["--providers", "memory,cloudflare-local"], ["call", "counter", '{"start":0}', "fail"], { cloudflare: divergent })
  expect(all, 1, "every part differs")
  assert.deepEqual(all.out, ["differ: exit, stdout, stderr", "memory            exit 1", "cloudflare-local  exit 0",
    "--- stdout: memory", "+++ stdout: cloudflare-local", "+3",
    "--- stderr: memory", "+++ stderr: cloudflare-local", '-{"error":"nope"}'])
  assert.deepEqual(diff(["a", "b", "c"], ["a", "x", "c"]), [" a", "-b", "+x", " c"], "a line diff keeps what is common")
  ok("CHECK2 a deliberately divergent stub provider: the providers grouped, each differing part (exit, stdout, stderr) shown as a diff against the first group's; exit 1")

  // ---------------------------------------------------------------- CHECK3 normalization (criterion 3)
  const created = await at([], ["create", "counter", "start:=1"])
  expect(created, 0, "create: keys differ by nature")
  assert.deepEqual(created.out, ["agree: memory, sqlite (exit 0)", '{"key":"create:#1"}'])
  const submitted = await at([], ["submit", "counter", '{"start":3}', "next"])
  expect(submitted, 0, "submit: handles differ by nature")
  assert.deepEqual(submitted.out, ["agree: memory, sqlite (exit 0)", '{"actor":{"actor":"counter","key":"arg:{\\"start\\":3}"},"method":"next","handle":"handle:#1"}'])
  const n = (out: string, err = "") => normalize(out, err)
  assert.deepEqual(n("create:aaa then create:bbb\n"), n("create:ccc then create:ddd\n"), "two keys agree with two keys")
  assert.notDeepEqual(n("create:aaa then create:aaa\n"), n("create:ccc then create:ddd\n"), "the same key twice differs from two keys")
  assert.deepEqual(n('{"handle":"c-1"}\n{"handle":"c-1"}\n'), n('{"handle":"c-9"}\n{"handle":"c-9"}\n'))
  assert.notDeepEqual(n('{"handle":"c-1"}\n{"handle":"c-1"}\n'), n('{"handle":"c-8"}\n{"handle":"c-9"}\n'))
  assert.deepEqual(n('{"error":"see \\"handle\\":\\"c-1\\""}'), n('{"error":"see \\"handle\\":\\"c-2\\""}'), "a handle quoted inside a string")
  assert.deepEqual(n('{"function":"remind","timer":"t-1","at":"2026-12-16T10:00:00.000Z"}'), n('{"function":"remind","timer":"t-2","at":"2026-12-16T10:00:00.004Z"}'), "a timer id, and the time its reference prints")
  assert.notDeepEqual(n('{"at":"2026-12-16T10:00:00.000Z"}'), n('{"at":"2026-12-16T10:00:00.004Z"}'), "a time outside a timer reference is not normalized")
  assert.deepEqual(n("", "shem: cut off; to retry it as the same call: --idempotency-key 1b2c\n"), n("", "shem: cut off; to retry it as the same call: --idempotency-key 9f8e\n"), "a cut-off call's idempotency key")
  assert.deepEqual(n("create:aaa", "--idempotency-key k1 create:aaa").stderr, "--idempotency-key key:#1 create:#1", "one numbering across stdout and stderr")
  assert.notDeepEqual(n('"a-5c1e0000-0000-5000-8000-000000000000"'), n('"a-5c1e0000-0000-5000-8000-000000000001"'), "nothing else: a uuid in a value is compared")
  ok("CHECK3 keys from create, receipt handles, timer ids (and the times a timer reference prints) and cut-off idempotency keys are normalized consistently: the same key twice differs from two keys; nothing else is")

  // ---------------------------------------------------------------- CHECK4 notes (criterion 4)
  assert.deepEqual(created.err, ["shem: note: memory: this application is on ShemProvider.memory, which keeps nothing past this process: the actor created ends with it; to keep it, choose --provider sqlite, or run the application with shem serve and add its --url"],
    "memory's note shown (sqlite has none), and the runs agree")
  const createdJson = verdict(await at(["--json"], ["create", "counter", "start:=1"]))
  assert.equal(createdJson.agree, true)
  assert.match(createdJson.runs[0]!.stderr, /^shem: note: this application is on ShemProvider\.memory/, "the note in memory's run")
  assert.equal(createdJson.groups[0]!.stderr, "", "and not in what is compared")
  ok("CHECK4 shem: note: lines are shown (on stderr, named by provider; in --json's runs) and not compared")

  // ---------------------------------------------------------------- CHECK5 --json (criterion 5)
  const j = await at(["--json", "--providers", "memory,sqlite,cloudflare-local"], ["call", "counter", '{"start":0}', "add", "by:=2"], { cloudflare: divergent })
  expect(j, 1, "--json, differing")
  assert.equal(j.out.length, 1, "one object, one line off a terminal")
  const v = verdict(j)
  assert.deepEqual(Object.keys(v), ["command", "agree", "differ", "runs", "groups", "failed"])
  assert.deepEqual([v.command, v.agree, v.differ], [["call", "counter", '{"start":0}', "add", "by:=2"], false, ["stdout"]])
  assert.deepEqual(v.runs.map((r) => [r.provider, r.exit, r.stdout, r.stderr, typeof r.ms]),
    [["memory", 0, "2\n", "", "number"], ["sqlite", 0, "2\n", "", "number"], ["cloudflare-local", 0, "3\n", "", "number"]])
  assert.deepEqual(v.groups, [{ providers: ["memory", "sqlite"], exit: 0, stdout: "2\n", stderr: "" }, { providers: ["cloudflare-local"], exit: 0, stdout: "3\n", stderr: "" }])
  assert.deepEqual(v.failed, [])
  const tty = await at(["--json"], ["call", "fn/greet", "name=Ada"], { isTTY: true })
  assert.ok(tty.out.length > 1 && JSON.parse(tty.out.join("\n")).agree === true, "indented on a terminal")
  ok("CHECK5 --json prints one object: command, agree, differ, runs (provider, exit, stdout, stderr, ms), groups and failed, the outputs normalized")

  // ---------------------------------------------------------------- CHECK6 refusals (criterion 6)
  usage(await check(["--app", appPath]), /^shem: check runs the command after --, and none is given/, "no --")
  usage(await check(["--app", appPath, "--"]), /^shem: check runs the command after --, and none is given/, "nothing after --")
  usage(await check(["--app", appPath, "call", "--", "fn/greet"]), /^shem: check takes its command after --, not before it: "call"/, "words before --")
  usage(await at(["--providers", "memory,sqlit"], ["call", "fn/greet", "name=A"]), /^shem: --providers "sqlit" is no provider: memory, sqlite, cloudflare-local, golem-local, or all; did you mean sqlite\?/, "an unknown provider")
  usage(await at(["--providers", "memory,memory"], ["call", "fn/greet", "name=A"]), /names memory twice/, "a provider twice")
  usage(await at(["--providers", "sqlite:x.db"], ["call", "fn/greet", "name=A"]), /check makes a fresh store for each run; give sqlite/, "sqlite:<file>")
  usage(await at(["--providers", "cluster"], ["call", "fn/greet", "name=A"]), /Cluster is not offered in process/, "cluster")
  usage(await at(["--timeout", "soon"], ["call", "fn/greet", "name=A"]), /--timeout "soon" is not a duration/, "a timeout that is no duration")
  usage(await check(["--app", withProvider, "--", "call", "fn/greet", "name=A"]), /^shem: this module's Layer includes its provider; leave it out/, "a module that includes its provider")
  for (const flag of [["--url", "http://x"], ["--url=http://x"], ["--target", "dev"], ["--provider", "sqlite"], ["-H", "A: b"], ["--header", "A: b"]])
    usage(await at([], ["call", "fn/greet", "name=A", ...flag]), /in the command: check supplies the place/, `${flag[0]} in the command`)
  usage(await at([], ["call", "fn/greet", "name=A", "--app", appPath]), /--app in the command: give it to check, before --/, "--app in the command")
  for (const c of ["check", "serve", "dev", "deploy", "rollback", "restart", "mcp", "completion", "help", "init", "doctor", "targets"])
    usage(await at([], [c]), new RegExp(`^shem: ${c} does not run a call against an application`), c)
  usage(await at([], ["--version"]), /^shem: --version does not run a call against an application/, "--version")
  for (const c of ["list", "describe", "schema"]) usage(await at([], [c]), new RegExp(`^shem: ${c} reads the module, not the provider`), c)
  usage(await at([], ["cal", "fn/greet"]), /^shem: "cal" is no shem command; did you mean call\?/, "an unknown command")
  usage(await check(["--app", appPath, "--url", "http://x", "--", "call", "fn/greet"]), /--url: check runs the application in process/, "check's own --url")
  usage(await check(["--app", appPath, "--provider", "sqlite", "--", "call", "fn/greet"]), /--provider: check runs on the providers --providers names/, "check's own --provider")
  usage(await check(["--", "call", "fn/greet"]), /^shem: no application module/, "no module")
  ok("CHECK6 refusals exit 2: nothing after --; words before it; an unknown provider; a module that includes its provider; --url, --target, --provider or -H in the command; a command from the refused list (and list, describe, schema)")

  // ---------------------------------------------------------------- CHECK7 a provider that cannot start (criterion 7)
  const notInstalled = await at(["--providers", "memory,cloudflare-local"], ["call", "fn/greet", "name=Ada"], { cloudflare: missing })
  expect(notInstalled, 3, "a provider whose tool is missing")
  assert.deepEqual(notInstalled.out, ["agree: memory (exit 0)", '"Hello, Ada!"'], "the others still reported on stdout")
  assert.deepEqual(notInstalled.err, ["shem: cloudflare-local could not start: Miniflare is not installed (npm install miniflare)"])
  const golem = await at(["--json", "--providers", "memory,sqlite,golem-local"], ["call", "fn/greet", "name=Ada"])
  expect(golem, 3, "golem-local, its package not beside the module")
  assert.deepEqual(verdict(golem).failed, [{ provider: "golem-local", error: "the shem-golem package is not installed beside the application (npm install shem-golem)" }])
  assert.deepEqual([verdict(golem).agree, verdict(golem).runs.map((r) => r.provider)], [true, ["memory", "sqlite"]])
  const timedOut = await at(["--providers", "memory,cloudflare-local", "--timeout", "300ms"], ["call", "fn/greet", "name=Ada"], { cloudflare: never })
  expect(timedOut, 3, "a provider that never starts")
  assert.deepEqual(timedOut.err, ["shem: cloudflare-local could not start: timed out after 300ms (starting)"])
  assert.deepEqual(timedOut.out, ["agree: memory (exit 0)", '"Hello, Ada!"'])
  const allOf = await at(["--providers", "all"], ["call", "fn/greet", "name=Ada"], { cloudflare: { ...missing, check: async () => { throw new Error("Miniflare is not installed") } } })
  expect(allOf, 0, "all: the providers installed")
  assert.deepEqual(allOf.out, ["agree: memory, sqlite (exit 0)", '"Hello, Ada!"'])
  assert.deepEqual(allOf.err, ["shem: note: --providers all leaves out cloudflare-local: Miniflare is not installed",
    "shem: note: --providers all leaves out golem-local: the shem-golem package is not installed beside the application (npm install shem-golem)"], "each left out with a note")
  ok("CHECK7 a provider that cannot start (its tool missing, its package missing, a timeout) exits 3, named on stderr, the other providers' runs on stdout; all leaves out, with a note, a provider whose launcher is missing or whose check fails")

  // ---------------------------------------------------------------- CHECK8 fresh instances (criterion 8)
  for (const round of [1, 2]) {
    const next = await at(["--providers", "memory,sqlite"], ["call", "counter", '{"start":0}', "next"])
    expect(next, 0, `round ${round}`)
    assert.deepEqual(next.out, ["agree: memory, sqlite (exit 0)", "1"], `round ${round}: a fresh counter on each provider, and in each check`)
  }
  assert.ok(!existsSync(join(root, "dist", "test", ".shem")), "nothing in the module's home")
  ok("CHECK8 each run starts from a fresh instance: an actor in one provider's run is not seen by another's, nor by a second check")

  // ---------------------------------------------------------------- CHECK9 --keep (criterion 9)
  assert.deepEqual(leftBehind(), [], "without --keep nothing is left behind")
  const kept = await at(["--keep", "--json"], ["call", "counter", '{"start":0}', "next"])
  expect(kept, 0, "--keep")
  const store = verdict(kept).runs.find((r) => r.provider === "sqlite")!.kept!
  assert.ok(store.startsWith(scratch) && store.endsWith("store.db") && existsSync(store), "sqlite's store kept")
  assert.deepEqual(kept.err, [JSON.stringify({ shem: "note: memory keeps nothing past its run", kind: "note" }), JSON.stringify({ shem: `kept sqlite: ${store}`, kind: "step" })], "with --json, its lines as JSON")
  assert.deepEqual(leftBehind().length, 1, "only sqlite's folder")
  ok("CHECK9 --keep leaves each store and prints where (memory keeps nothing); without it nothing is left behind")

  // ---------------------------------------------------------------- CHECK10 help (criterion 10)
  const help = await check(["--help"])
  expect(help, 0, "check --help")
  for (const l of ["run one shem command on several providers, each fresh", "shem check", "command...", "--providers list", "--timeout duration", "--keep", "--json", "--app module",
    "shem check --providers memory,sqlite -- call fn/greet name=Ada"])
    assert.ok(help.out.some((x) => x.includes(l)), `check --help says ${l}`)
  assert.ok((await captured(["--help"]).pipe(Effect.runPromise)).out.some((l) => l.trim().startsWith("check ")), "shem --help lists check")
  ok("CHECK10 shem check --help matches the sketch; shem --help lists it")

  // ---------------------------------------------------------------- CHECK11 golem-local's launcher is given the module's actors
  const given: Array<Cli.LocalOptions> = []
  const greeting: Launcher = { start: async (o) => { given.push(o); return { handle: async () => json("Hello, Ada!"), stop: async () => {}, store: null } } }
  const golemRun = await at(["--providers", "memory,golem-local"], ["call", "fn/greet", "name=Ada"], { golem: greeting, cloudflare: divergent })
  expect(golemRun, 0, "golem-local agreeing with memory")
  assert.equal(given.length, 1)
  // (the module hosts two actors, counter and ticker: test/cli-app.ts's implementations)
  assert.equal((given[0]!.actors ?? []).length, 2, "the module's actor implementations given to the launcher (its permission cards)")
  const cloudGiven: Array<Cli.LocalOptions> = []
  await at(["--providers", "memory,cloudflare-local"], ["call", "fn/greet", "name=Ada"], { cloudflare: { start: async (o) => { cloudGiven.push(o); return { handle: async () => json("Hello, Ada!"), stop: async () => {}, store: null } } } })
  assert.deepEqual(cloudGiven.map((o) => o.actors), [[]], "none collected for cloudflare-local (the module's Layer is not built for it)")
  ok("CHECK11 golem-local's launcher is given the module's actor implementations (for its permission cards); cloudflare-local's none")
  await check12()
  await check13()
})

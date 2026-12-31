// Ticket 336, system (on Bun): the real `shem console` (node_modules/shem's bin, the CLI a user runs) under a pty, at
// 80×24 and 140 columns, against #331's gated fixture.
//
// - A deep link from argv opens at its view, and `q` quits.
// - The terminal is restored after `q`, after SIGINT, and after a crash the test causes (crash-host.ts: the real host
//   with an uncaught exception after its first frame): the output ends by leaving the alternate screen and showing the
//   cursor, and the pty's line discipline is back in canonical mode with echo (raw mode off; the pty helper reads
//   termios, which is what `stty -a` prints).
// - `--token-env SHEM_TOKEN`: the token is in the argv of neither `shem console` nor any child it starts (read from
//   `ps`), in no child's environment, and every file the host stores is mode 600.
// - With Bun absent from the PATH, `shem console` prints one line naming what to install and `shem console --web`,
//   and exits non-zero.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, test } from "bun:test"
import { Screen } from "../../../src/core/console.ts"
import { linkOf } from "../../../src/core/routes.ts"
import { APP, descendants, type Dev, NODE, PACKAGE, SHEM_BIN, startDev } from "../../fixture/shem-dev.ts"
import { spawnPty } from "./pty.ts"

let dev: Dev, cart: string, home: string
beforeAll(async () => {
  dev = await startDev({ gated: true })
  cart = (JSON.parse(dev.shem(["actors", "cart", "--json"])) as { actors: ReadonlyArray<{ key: string }> }).actors[0]!.key
  home = mkdtempSync(join(tmpdir(), "shem-console-host-frames-"))
}, 90_000)
afterAll(async () => {
  await dev?.stop()
  if (home !== undefined) rmSync(home, { recursive: true, force: true })
}, 30_000)

/** `shem console` with the token in `$SHEM_TOKEN` and named by `--token-env`, never in argv; `more` adds words. */
const shemConsole = (more: ReadonlyArray<string>, size: { cols: number; rows: number }, env: Record<string, string> = {}) =>
  spawnPty([NODE, SHEM_BIN, "console", "--app", APP, "--url", dev.url, "--token-env", "SHEM_TOKEN", ...more], {
    ...size, env: { SHEM_CONSOLE: PACKAGE, SHEM_CONSOLE_BUN: process.execPath, SHEM_CONSOLE_HOME: home, SHEM_TOKEN: dev.token!, ...env }
  })

const drawnList = (o: string) => o.includes("\x1b[?1049h") && o.includes("LAST ACTIVITY") && o.includes("connected")
/** The output ends restored: the alternate screen left after it was last entered, and the cursor shown after that. */
const endsRestored = (out: string) => {
  const entered = out.lastIndexOf("\x1b[?1049h"), left = out.lastIndexOf("\x1b[?1049l"), shown = out.lastIndexOf("\x1b[?25h")
  assert.ok(left > entered, "the alternate screen is left after it was entered")
  assert.ok(shown > entered, "the cursor is shown again")
}

for (const [cols, rows] of [[80, 24], [140, 40]] as const) {
  test(`a deep link from argv opens at its view at ${cols}×${rows}, and q quits`, async () => {
    const link = linkOf({ connection: "local", screen: Screen.Actor({ type: "cart", key: cart }) })
    const pty = shemConsole([link], { cols, rows })
    try {
      await pty.until((o) => o.includes("\x1b[?1049h") && o.includes("State after turn") && o.includes(cart.slice(0, 12)), "the actor's State tab")
      pty.write("q")
      assert.equal(await pty.exited(), 0)
      endsRestored(pty.output())
      assert.deepEqual(pty.unrestored(), [])
    } finally { pty.close() }
  }, 60_000)
}

for (const how of ["q", "SIGINT", "a crash"] as const)
  test(`the terminal is restored after ${how}`, async () => {
    const pty = how === "a crash"
      ? spawnPty([process.execPath, join(PACKAGE, "test", "system", "tui", "crash-host.ts")], { cols: 80, rows: 24 })
      : shemConsole([], { cols: 80, rows: 24 })
    try {
      await pty.until(how === "a crash" ? (o) => o.includes("\x1b[?1049h") && o.includes("planted") : drawnList, "the first frame")
      if (how === "q") pty.write("q")
      if (how === "SIGINT") pty.signal("SIGINT")
      const code = await pty.exited()
      if (how === "q") assert.equal(code, 0)
      if (how === "a crash") {
        assert.equal(code, 1, "a crash exits 1")
        assert.match(pty.output(), /shem console: planted crash/, "and says what failed")
      }
      endsRestored(pty.output())
      assert.deepEqual(pty.unrestored(), [], `after ${how} (exit ${code})`)
    } finally { pty.close() }
  }, 60_000)

/** Each process's command line and, where `ps` shows it, environment: `shem console` and its descendants. */
const processes = (pid: number) => [pid, ...descendants(pid)].map((p) => {
  const args = (() => { try { return execFileSync("ps", ["-o", "args=", "-p", String(p)], { encoding: "utf8" }) } catch { return "" } })()
  const env = (() => {
    try {
      return process.platform === "linux"
        ? execFileSync("cat", [`/proc/${p}/environ`], { encoding: "utf8" }).replace(/\0/g, "\n")
        : execFileSync("ps", ["eww", "-o", "command=", "-p", String(p)], { encoding: "utf8" })
    } catch { return "" }
  })()
  return { pid: p, args, env }
})

test("the token: in no process's argv or child's environment; every file the host stores is mode 600", async () => {
  const pty = shemConsole([], { cols: 80, rows: 24 })
  try {
    await pty.until(drawnList, "the list")
    const seen = processes(pty.pid)
    assert.ok(seen.length >= 2, `shem console and the console under it: ${JSON.stringify(seen.map((s) => s.args))}`)
    assert.ok(seen.some((s) => /src\/tui\/main\.ts/.test(s.args)), "the terminal console is among them")
    for (const s of seen) assert.ok(!s.args.includes(dev.token!), `the token in the argv of ${s.args}`)
    // (shem console's own environment holds $SHEM_TOKEN, where the user put it; no child of it does)
    for (const s of seen.slice(1)) {
      assert.ok(s.env !== "", `the environment of ${s.args.trim()} was read`)
      assert.ok(!s.env.includes(dev.token!), `the token in the environment of ${s.args.trim()}`)
      assert.ok(!/SHEM_CONSOLE_HEADERS/.test(s.env), `the headers in the environment of ${s.args.trim()}`)
    }
    assert.ok(!pty.output().includes(dev.token!), "the token is never drawn")
    pty.write("q")
    assert.equal(await pty.exited(), 0)
    const files = readdirSync(home, { recursive: true }).map((f) => join(home, String(f))).filter((f) => statSync(f).isFile())
    assert.ok(files.length > 0, "the host stored its saved connection")
    for (const f of files) assert.equal(statSync(f).mode & 0o777, 0o600, f)
  } finally { pty.close() }
}, 60_000)

test("with Bun absent from the PATH: one line naming what to install and shem console --web, exit non-zero", async () => {
  const bin = mkdtempSync(join(tmpdir(), "shem-console-nobun-"))
  try {
    const node = execFileSync(NODE === "node" ? "which" : "echo", [NODE], { encoding: "utf8" }).trim()
    symlinkSync(node, join(bin, "node"))
    const env: Record<string, string> = { ...process.env as Record<string, string>, PATH: `${bin}:/usr/bin:/bin`, SHEM_CONSOLE: PACKAGE, SHEM_CONSOLE_HOME: home, SHEM_TOKEN: dev.token! }
    delete env.SHEM_CONSOLE_BUN
    assert.throws(() => execFileSync("sh", ["-c", "command -v bun"], { env }), "no bun on this PATH")
    const pty = spawnPty([join(bin, "node"), SHEM_BIN, "console", "--app", APP, "--url", dev.url, "--token-env", "SHEM_TOKEN"], { cols: 80, rows: 24, env: { PATH: env.PATH!, SHEM_CONSOLE: PACKAGE, SHEM_CONSOLE_HOME: home, SHEM_TOKEN: dev.token!, SHEM_CONSOLE_BUN: "" } })
    try {
      const code = await pty.exited()
      assert.notEqual(code, 0)
      const lines = pty.output().split(/\r?\n/).filter((l) => l.trim() !== "")
      assert.equal(lines.length, 1, JSON.stringify(lines))
      assert.match(lines[0]!, /Bun 1\.3\.14/)
      assert.match(lines[0]!, /shem console --web/)
      assert.deepEqual(pty.unrestored(), [])
    } finally { pty.close() }
  } finally { rmSync(bin, { recursive: true, force: true }) }
}, 60_000)

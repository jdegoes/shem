// Ticket 333, system (on Bun): the pty helper proves itself (test/system/tui/pty.ts). The child sees an 80×24 tty
// and a resize reaches it; the real `shem console` leaves the terminal restored on q and on SIGINT; and a planted
// crash that leaves raw mode on and the alternate screen entered fails the restore check, and each mode is read by
// its own bit on this platform (ticket 395).
import assert from "node:assert/strict"
import { afterAll, beforeAll, test } from "bun:test"
import { APP, type Dev, startDev } from "../../fixture/shem-dev.ts"
import { spawnConsole, spawnPty } from "./pty.ts"

let dev: Dev
beforeAll(async () => { dev = await startDev({ gated: true }) }, 90_000)
afterAll(async () => { await dev?.stop() }, 30_000)

test("the child sees an 80×24 tty, and a resize reaches it", async () => {
  const pty = spawnPty(["/bin/sh", "-c", "stty size; i=0; while [ $i -lt 100 ]; do sleep 0.05; s=$(stty size); [ \"$s\" != '24 80' ] && { echo \"now $s\"; exit 0; }; i=$((i+1)); done; exit 3"])
  try {
    await pty.until((o) => o.includes("24 80"), "the first size")
    pty.resize(120, 30)
    assert.equal(await pty.exited(), 0)
    assert.match(pty.output(), /now 30 120/)
    assert.deepEqual(pty.unrestored(), [])
  } finally { pty.close() }
})

const drawn = (o: string) => o.includes("\x1b[?1049h") && o.includes("LAST ACTIVITY") && o.includes("connected")

for (const how of ["q", "SIGINT"] as const)
  test(`shem console at 80×24: drawn, then ${how} leaves the terminal restored`, async () => {
    const pty = spawnConsole(dev, APP, { cols: 80, rows: 24 })
    try {
      await pty.until(drawn, "the list")
      assert.ok(!pty.output().includes(dev.token!), "the token is never drawn")
      if (how === "q") pty.write("q")
      else pty.signal("SIGINT")
      const code = await pty.exited()
      if (how === "q") assert.equal(code, 0)
      assert.deepEqual(pty.unrestored(), [], `after ${how} (exit ${code})`)
    } finally { pty.close() }
  }, 60_000)

test("shem console: a resize reaches it, and it draws at the new width", async () => {
  const pty = spawnConsole(dev, APP, { cols: 80, rows: 24 })
  try {
    await pty.until(drawn, "the list")
    const before = pty.output().length
    pty.resize(140, 40)
    // (a cell addressed below row 24: drawn at the new size, which an 80×24 frame never addresses)
    await pty.until((o) => /\x1b\[(2[5-9]|3\d|40);\d+H/.test(o.slice(before)), "a cell drawn below row 24")
    pty.write("q")
    assert.equal(await pty.exited(), 0)
    assert.deepEqual(pty.unrestored(), [])
  } finally { pty.close() }
}, 60_000)

test("a planted crash that leaves raw mode on fails the restore check", async () => {
  const pty = spawnPty(["/bin/sh", "-c", "printf '\\033[?1049h'; stty raw -echo; exit 1"])
  try {
    assert.equal(await pty.exited(), 1)
    const bad = pty.unrestored()
    assert.ok(bad.some((b) => /raw mode is on/.test(b)), bad.join("; "))
    assert.ok(bad.some((b) => /echo/.test(b)), bad.join("; "))
    assert.ok(bad.some((b) => /alternate screen/.test(b)), bad.join("; "))
  } finally { pty.close() }
})

// (ticket 395: each mode read alone, by its own bit on this platform. Read at macOS's ICANON bit on Linux, `stty
// -icanon` looked restored, and the crash above was named only by its echo)
for (const [mode, named, quiet] of [["-icanon", /raw mode is on/, /echo/], ["-echo", /echo/, /raw mode is on/]] as const)
  test(`a crash that leaves only ${mode} is named by that mode alone`, async () => {
    const pty = spawnPty(["/bin/sh", "-c", `stty ${mode}; exit 1`])
    try {
      assert.equal(await pty.exited(), 1)
      const bad = pty.unrestored()
      assert.ok(bad.some((b) => named.test(b)), `${mode}: ${bad.join("; ")}`)
      assert.ok(!bad.some((b) => quiet.test(b)), `${mode}: ${bad.join("; ")}`)
    } finally { pty.close() }
  })

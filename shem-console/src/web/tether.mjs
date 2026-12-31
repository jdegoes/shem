// A process's tie to its owner, the process that started it (ticket 402; ticket 191). Loaded by `node --import` into
// what the web backend hosts (hosted.ts) and what the test fixture starts (test/fixture/shem-dev.ts), and imported
// by the web process itself (main.ts), so none outlives what started it. Every 200 ms it checks that its parent is
// still the one that started it and still runs. When it is not (the owner was killed, or ended without stopping it),
// the process stops as on SIGTERM (a `shem dev` or `shem serve` stops its versions, and removes its own temporary
// folder), its folder (`$SHEM_CONSOLE_TETHER_DIR`, when set) is removed as it exits, and after 5 s it is killed if it
// has not gone. A process that exits for another reason (a SIGTERM its owner sent, exiting or not) also removes the
// folder as it exits (ticket 412). A `shem dev`'s or `shem serve`'s versions need no tether of their own: each stops
// when its front's IPC channel to it closes. dev's versions
// need no watch of their own: each stops when dev's IPC channel to it closes, dev killed or not.
import { rmSync } from "node:fs"

const owner = process.ppid
const dir = process.env.SHEM_CONSOLE_TETHER_DIR
const GRACE_MS = 5000

const ownerGone = () => {
  if (process.ppid !== owner) return true
  try { process.kill(owner, 0); return false } catch (e) { return e.code === "ESRCH" }
}
const removeDir = () => { if (dir !== undefined && dir !== "") rmSync(dir, { recursive: true, force: true }) }

const watch = setInterval(() => {
  if (!ownerGone()) return
  clearInterval(watch)
  process.kill(process.pid, "SIGTERM")
  setTimeout(() => { removeDir(); process.kill(process.pid, "SIGKILL") }, GRACE_MS).unref()
}, 200)
watch.unref()
// (the folder is this process's own, and it is the last to write there: removed as it exits, however it was stopped.
// An owner that stops it removes the folder at once, while it may still be stopping and writing there again: a `shem
// serve` makes its store's folder whenever it takes the store (`holdStore`'s `mkdir -p`). Ticket 412)
process.once("exit", removeDir)

// The console's test lock, first come, first served (ticket 449). A runner that must wait joins a queue in the lock's
// folder (`queue/`): one file per waiter, named by its arrival time and PID, holding the PID and that process's start
// time. It takes the lock only when its own file is the queue's head. A head whose process is gone (`kill -0` fails)
// or whose PID now names a process started at another time (a reused PID) is dropped, so one killed run never blocks
// the rest. A run that releases the lock and asks again (npm test, then npm run properties) joins at the back.
import { spawnSync } from "node:child_process"
import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/** A process's start time as `ps` gives it, or null when no process has that PID. */
export const startOf = (pid) => {
  try { process.kill(pid, 0) } catch (e) { if (e.code !== "EPERM") return null }
  const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" })
  const s = r.stdout.trim()
  return r.status === 0 && s !== "" ? s : null
}

const queueOf = (lockDir) => join(lockDir, "queue")

/** Join `lockDir`'s queue as `pid`, arrived at `now` (ms); returns the entry's file name. */
export const enqueue = (lockDir, pid = process.pid, now = Date.now(), start = startOf(pid)) => {
  const dir = queueOf(lockDir)
  mkdirSync(dir, { recursive: true })
  const name = `${String(now).padStart(15, "0")}-${pid}`
  writeFileSync(join(dir, name), JSON.stringify({ pid, start }))
  return name
}

/** Leave the queue (the lock taken, or the run stopped). */
export const dequeue = (lockDir, name) => { try { unlinkSync(join(queueOf(lockDir), name)) } catch {} }

/** The queue's live head, dropping each dead or reused-PID entry before it; undefined when the queue is empty. */
export const headOf = (lockDir, start = startOf) => {
  let names
  try { names = readdirSync(queueOf(lockDir)).sort() } catch { return undefined }
  for (const name of names) {
    let entry
    try { entry = JSON.parse(readFileSync(join(queueOf(lockDir), name), "utf8")) } catch { continue }
    const now = start(entry.pid)
    if (now !== null && now === entry.start) return name
    dequeue(lockDir, name)
  }
  return undefined
}

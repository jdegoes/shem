// Ticket 446, unit: the runner's test lock is one for the whole machine. Two runners started from different worktree
// paths take the same lock folder, so the second finds the first holding it and waits (code/shem/test/lock.mjs); $SHEM_CONSOLE_LOCK_DIR still overrides it. A planted twin that locks each worktree's
// own folder, as the runner did before, lets both hold a lock at once and fails the law.
import { assert, describe, it } from "@effect/vitest"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
// @ts-expect-error (a plain .mjs module, no types)
import { acquire, holder } from "../../../shem/test/lock.mjs"
// @ts-expect-error (a plain .mjs module, no types)
import { lockDir, lockDirFor } from "../lock-dir.mjs"

type LockDir = (packageDir: string, env: Record<string, string>, base: string) => string
const WORKTREES = ["/repo/a/code/shem-console", "/elsewhere/b/code/shem-console"]

/** Whether a runner from each worktree contends for one lock: once the first holds its lock, the second finds a live
 *  holder of its own (the runner then waits: test/run.mjs). */
const contend = (dirOf: LockDir, base: string): boolean => {
  const [a, b] = WORKTREES.map((w) => dirOf(w, {}, base))
  const release = (acquire as (d: string, p: string, w: string) => () => void)(a!, "test", "the first runner")
  try { return (holder as (d: string) => { readonly pid: number } | undefined)(b!)?.pid === process.pid }
  finally { release() }
}

describe("the runner's test lock is the machine's, not the worktree's (ticket 446)", () => {
  it("two runners from different worktree paths contend for the same lock", () => {
    const base = mkdtempSync(join(tmpdir(), "shem-console-lockdir-"))
    try {
      assert.strictEqual(lockDirFor(WORKTREES[0], {}, base), lockDirFor(WORKTREES[1], {}, base))
      assert.isTrue(contend((w, env, b) => lockDir(w, env, b), base))
    } finally { rmSync(base, { recursive: true, force: true }) }
  })

  it("planted twin: a lock in each worktree's own folder lets both run at once", () => {
    const base = mkdtempSync(join(tmpdir(), "shem-console-lockdir-"))
    try {
      const perWorktree: LockDir = (w, _env, b) => { const d = mkdtempSync(join(b, w.split("/")[2]! + "-")); return d }
      assert.isFalse(contend(perWorktree, base), "the old per-worktree lock never queues")
    } finally { rmSync(base, { recursive: true, force: true }) }
  })

  it("$SHEM_CONSOLE_LOCK_DIR overrides it, so a test's nested runs lock apart", () => {
    assert.strictEqual(lockDirFor(WORKTREES[0], { SHEM_CONSOLE_LOCK_DIR: "/x/own" }, "/base"), "/x/own")
    assert.strictEqual(lockDirFor(WORKTREES[0], { SHEM_CONSOLE_LOCK_DIR: "" }, "/base"), join("/base", "shem-console-test-lock"), "empty: the default")
  })
})

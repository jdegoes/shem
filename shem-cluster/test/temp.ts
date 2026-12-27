// A test file's temporary folders: made as `mkdtempSync` makes them, and deleted when the file's process exits (its
// own end, or process.exit), so a file leaves nothing behind (the runner, Shem's test/run-file.mjs, fails a file that
// does).
import { mkdtempSync, rmSync } from "node:fs"

const made: Array<string> = []
process.on("exit", () => { for (const dir of made) try { rmSync(dir, { recursive: true, force: true }) } catch {} })

/** `dir` kept past this process's exit (a failing check's evidence: its logs, its store), not deleted. */
export const keepTemp = (dir: string): void => { const i = made.indexOf(dir); if (i >= 0) made.splice(i, 1) }
/** `mkdtempSync(prefix)`, deleted with everything in it when this process exits. */
export const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(prefix)
  made.push(dir)
  return dir
}

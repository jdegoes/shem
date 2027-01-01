// A test file's temporary folders: made as `mkdtempSync` makes them, and deleted when the file's process exits (its
// own end, or process.exit), so a file leaves nothing behind (the runner, Shem's test/run-file.mjs, fails a file that
// does).
import { appendFileSync, mkdtempSync, rmSync } from "node:fs"

const made: Array<string> = []
process.on("exit", () => { for (const dir of made) try { rmSync(dir, { recursive: true, force: true }) } catch {} })

/** `dir` kept past this process's exit (a failing check's evidence: its logs, its store), not deleted. Under the test
 *  runner (Shem's test/run-file.mjs) its path goes to `SHEM_KEPT_LIST`, so the runner moves it beside the file's kept
 *  output instead of deleting it with the file's TMPDIR (ticket 515). */
export const keepTemp = (dir: string): void => {
  const i = made.indexOf(dir)
  if (i >= 0) made.splice(i, 1)
  const list = process.env.SHEM_KEPT_LIST
  if (list !== undefined && list !== "") try { appendFileSync(list, `${dir}\n`) } catch {}
}
/** `mkdtempSync(prefix)`, deleted with everything in it when this process exits. */
export const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(prefix)
  made.push(dir)
  return dir
}

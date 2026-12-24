// A check's evidence of what it judged (ticket 32, the coordinator's ruling of 2026-12-21): written into the run's
// SHEM_GOLEM_EVIDENCE directory (scripts/golem-server.mjs makes it), which a failed run keeps whole in its kept
// directory (`keepFailed`; its check is scripts/evidence-check.mjs). A check writes what it read when it fails (an oplog
// slice, its steps' times), so the failure can be traced from the kept run, not only from its one line.
//   import { writeEvidence } from "./evidence.mjs"
//   const at = writeEvidence("oplog-page", "slice", { handle, entries })   // its path, or undefined outside a harness
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/** `data` (a string as it is, anything else as JSON) written as `<check>-<name>[.json]` in SHEM_GOLEM_EVIDENCE: its
 *  path, or undefined where no harness set the directory (a check run by hand), said once on stderr. A write that fails
 *  throws: evidence asked for and lost is a failure of its own. */
export const writeEvidence = (check, name, data) => {
  const dir = process.env.SHEM_GOLEM_EVIDENCE
  if (!dir) { if (!warned) { warned = true; console.error(`# evidence: no SHEM_GOLEM_EVIDENCE (not under golem-server.mjs): ${check}'s ${name} not kept`) } return undefined }
  mkdirSync(dir, { recursive: true })
  const safe = `${check}-${name}`.replace(/[^A-Za-z0-9._-]+/g, "_")
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 1)
  const at = join(dir, typeof data === "string" ? safe : `${safe}.json`)
  writeFileSync(at, text)
  return at
}
let warned = false

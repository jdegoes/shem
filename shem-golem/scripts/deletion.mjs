// Whether this run's provider deletes helper agents (`host({ deleteHelpers })`, decision 503), and how a check that
// waits on it says so. src/main.ts and other/src/main.ts set `deleteHelpers: false` until Golem fixes G32 and G38
// (ticket 91); a run with deletion on edits both to `true` and sets SHEM_GOLEM_DELETE_HELPERS=1, and every check below
// then runs in full. Off, a check that needs a helper deleted prints exactly
// `skip - <check>: waits on Golem G32 and G38 (ticket 91, decision 503)` and passes; test.sh counts the skips in its
// summary line.
export const deleting = process.env.SHEM_GOLEM_DELETE_HELPERS === "1"
export const WAITS_ON_DELETION = "waits on Golem G32 and G38 (ticket 91, decision 503)"
/** Print the skip line for `check` (one that needs helpers deleted) when deletion is off; whether it was skipped. */
export const skipUnlessDeleting = (check) => {
  if (deleting) return false
  console.log(`skip - ${check}: ${WAITS_ON_DELETION}`)
  return true
}

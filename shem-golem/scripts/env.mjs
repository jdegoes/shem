// The server a script talks to, from its environment: scripts/golem-server.mjs sets each for the throwaway server it
// starts (npm test, npm run properties, npm run test:parallel). A script run without one fails at once instead of
// falling back to the main local server's ports (9881, 9006) or macOS's default data directory: a check that reached
// the developer's server would make agents there, and a sweep would delete them.
export const need = (name) => {
  const v = process.env[name]
  if (v === undefined || v === "") {
    console.error(`not ok - ${name} is not set: run this through scripts/golem-server.mjs (npm test), which starts a Golem server of its own and sets it`)
    process.exit(2)
  }
  return v
}

/** The Golem this repository is written and tested for (decision 515): scripts/golem-version.mjs runs
 *  ~/.tmp/shem-golem-<this>/bin/golem (or GOLEM_BIN) and refuses a binary that says another version. */
export const GOLEM_VERSION = "1.6.5"

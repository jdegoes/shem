// `shem --provider golem-local` (ticket 57): the launcher the `shem` command finds as `shem-golem/local` (its
// `LocalProvider`, `shem/cli`). What it checks before anything starts, each failure an Error the command says with exit
// 3: the `golem` CLI is installed; with `--golem-server <url>`, that server answers. Without `--golem-server` it would
// start a throwaway local Golem server for the command (`golem server run` on free ports, as scripts/golem-server.mjs
// does), which keeps nothing past it: said in a note.
//
// Not yet: generating the module's Golem component and deploying it (ticket 76's generated component, which golem-local
// shares with `shem deploy golem`), so after the checks the start fails, saying so. The component needs the module's
// implementations hosted by this package's `host` (an adapter as shem-cloudflare's src/app-host.ts, collecting the
// actor implementations from the module's Layer), its golem.yaml (agents' permission cards from scripts/cards.ts) and a
// deploy that waits for the new revision's load (scripts/deploy.mjs).
import { spawnSync } from "node:child_process"

/** The launcher, with how it runs `golem` and reaches a server (a test gives its own). */
export const make = (io = {
  golem: (args) => spawnSync("golem", args, { encoding: "utf8", timeout: 30_000 }),
  reach: (url) => fetch(url, { signal: AbortSignal.timeout(5_000) })
}) => {
  const start = async ({ golemServer, note }) => {
    const version = io.golem(["--version"])
    if (version.error !== undefined || version.status !== 0)
      throw new Error(version.error?.code === "ENOENT" ? "the golem CLI is not installed (golem-local deploys the application to a local Golem server with it: https://learn.golem.cloud)"
        : `the golem CLI does not run: ${String(version.error?.message ?? version.stderr ?? "").split("\n")[0]}`)
    if (golemServer !== undefined) {
      try { await io.reach(`${golemServer.replace(/\/+$/, "")}/healthcheck`) }
      catch (e) { throw new Error(`--golem-server ${golemServer} does not answer: ${String(e?.cause?.code ?? e?.message ?? e)}`) }
    } else note("golem-local without --golem-server starts a throwaway Golem server for this command (tens of seconds), which keeps nothing past it: give --golem-server <url> to reuse a running one, and keep its state")
    throw new Error("the application's Golem component cannot be generated yet (ticket 76's component generation, which golem-local deploys, is not built)")
  }
  // (shem doctor: the same checks, and the same end, as nothing is started before it)
  return { start, check: start }
}
/** The launcher `shem --provider golem-local` uses. */
export const launcher = make()

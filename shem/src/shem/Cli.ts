/**
 * `shem`: a Shem application's actors and functions from a shell, over its
 * HTTP surface (`Http.handler`). Each command is one route: the target is
 * spelled as the route's path, stdout is the answer's body, and the exit
 * code follows its status. In process, the application's handler is built
 * from the module it names; with `--url`, the command is a client of a
 * deployment, and the module (if any) adds only `list`, the hints and a
 * signing client. So a call prints and exits the same either way.
 *
 *     // app.ts
 *     export default Cli.app([Counter, Greet], env)
 *
 *     shem call counter '{"start":0}' add by:=2      # an actor's method
 *     shem call fn/greet name=Ada                    # a function
 *     shem submit counter null next | shem attach @-
 *     shem list counter --json
 *
 * Built on Effect's own command-line module, `effect/cli` (the command tree,
 * its flags, arguments, help and `--version`), run on Node by
 * `@effect/platform-node-shared`: Effect's Node layers for the services
 * `Command.run` needs (file system, path, stdio, terminal, child processes)
 * and `NodeRuntime.runMain`. Not `@effect/platform-node`, which re-exports
 * them but declares `redis` a required peer dependency, so every Shem user
 * would install it. Only this module, `cli/` and `bin/shem.mjs` import it: the core
 * (`shem`, `shem/provider`) does not, so no provider bundles it.
 *
 * The exit code is 0 for done (a result, a receipt, a call sent, an actor
 * created), 1 for a call that failed (an error, interruption or defect), 2
 * for a usage mistake (the command line, 400, 404), 3 when no application
 * answered (it did not start, `--url` cannot be reached, or what answered is
 * not Shem), 4 for 401 or 403, 5 when it is not supported here (a 501: a
 * route the provider cannot serve, such as `shem actors` on Cloudflare
 * without an API token; decisions 496 and 501).
 *
 * This module is the entry (`shem/cli`); the command line lives in `cli/`, one module per command, with the
 * command tree assembled in `cli/root.ts` (its header maps the modules and says how to add a command).
 */
export { app, appKey } from "./cli/app.js"
export { Application, Loader } from "./cli/module.js"
export type { AnyApp, App, AppOptions, Headers, Implements, Made, MadeApp, TypedApp } from "./cli/app.js"
export type { LocalOptions, LocalProvider, LocalRun } from "./cli/provider.js"
export { Launchers } from "./cli/provider.js"
export { keyOf, sourceOf } from "./cli/args.js"
export { exitOf } from "./cli/exit.js"
export { commandSchema, outputSchema } from "./cli/outputs.js"
export { layer, main, run } from "./cli/root.js"
export { version } from "./cli/version.js"

/** The flags every command shares (before or after its name): `--app`, `--url`, `--header`, `--target`. `$SHEM_APP`
 *  and `$SHEM_URL` are read where they are used (`app.ts`, `transport.ts`), below a target's values; `$SHEM_TARGET`
 *  is `--target`'s fallback. */
import { Config } from "effect"
import { Command, Flag } from "effect/cli"

const appFlag = Flag.String("app").pipe(Flag.withMetavar("module"),
  Flag.withDescription("the application module (default: $SHEM_APP, else \"shem\": {\"app\": ...} in the nearest package.json)"),
  Flag.optional)
const urlFlag = Flag.String("url").pipe(Flag.withMetavar("base"), Flag.withDescription("call a deployment (default: $SHEM_URL)"), Flag.optional)
const headerFlag = Flag.String("header").pipe(Flag.withAlias("H"), Flag.withMetavar("'Name: value'"),
  Flag.withDescription("send a header with --url (repeatable)"), Flag.atLeast(0))
const targetFlag = Flag.String("target").pipe(Flag.withMetavar("name"), Flag.withDescription("a named target (default: $SHEM_TARGET)"),
  Flag.withFallbackConfig(Config.String("SHEM_TARGET")), Flag.optional)
/** The root's flags, which every command shares: a command reads them as `yield* root` (its service is the root's
 *  by name, `shem`, so `shem` in `root.ts`, the root with its commands, provides it). */
export const root = Command.make("shem").pipe(Command.withSharedFlags({ app: appFlag, url: urlFlag, header: headerFlag, target: targetFlag }))

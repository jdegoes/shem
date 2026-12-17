/** `shem trigger`: a call sent without waiting for its end (`Prefer: respond-async`), now or `--at` a time. */
import { Option } from "effect"
import { Command, Flag } from "effect/cli"
import * as Http from "../Http.js"
import { keyFlag, restArg, targetArg } from "./args.js"
import { sendCall } from "./send.js"

const atFlag = Flag.String("at").pipe(Flag.withMetavar("time"), Flag.withDescription("trigger at an RFC 3339 time (2026-12-24T09:00:00Z)"),
  Flag.filterMap((t) => Option.fromNullishOr(Http.parseRfc3339(t)), () => "is not an RFC 3339 date-time (2026-12-24T09:00:00Z)"), Flag.optional)

export const trigger = Command.make("trigger", { target: targetArg, rest: restArg, key: keyFlag, at: atFlag },
  ({ target, rest, key, at }) => sendCall("trigger", target, rest, key, at)).pipe(
  Command.withDescription("send a call without waiting for its end (Prefer: respond-async; --at for a time); print null, or with --at the timer's reference (for timers cancel)"))

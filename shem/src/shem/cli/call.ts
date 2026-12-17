/** `shem call`: an actor's method or a function, called; its result printed. */
import { Option } from "effect"
import { Command } from "effect/cli"
import { keyFlag, restArg, targetArg } from "./args.js"
import { sendCall } from "./send.js"

export const call = Command.make("call", { target: targetArg, rest: restArg, key: keyFlag },
  ({ target, rest, key }) => sendCall("call", target, rest, key, Option.none())).pipe(
  Command.withDescription("call an actor's method or a function; print the result"))

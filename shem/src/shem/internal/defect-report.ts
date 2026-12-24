/**
 * The one report of a crash whose call ends interrupted (decision 636), on every provider: a function's
 * implementation (`<function>: ...`, `execute.ts`'s `asOverTheWire`) and an actor's handler (`<actor id> <method>:
 * ...`, `ActorHost.crashed`). `shem check` compares stderr without these lines (`cli/check.ts`), which only a host in
 * process prints as `shem:` lines; elsewhere they are the runtime's log.
 */
import type { ActorIn } from "./engine.js"

/** What every crash report says after what crashed. */
export const DEFECT_REPORT = "a defect; its call ends interrupted"
/** A crash's report: what crashed (`name`), then `DEFECT_REPORT`, then the defect. */
export const defectReport = (name: string, defect: string): string => `${name}: ${DEFECT_REPORT}: ${defect}`
/** The method an actor's turn belongs to: the invoked message's, else the top slot of the node the input is about (a
 *  method's invocation lives at its method's slot), `start` for a new actor's first turn. */
export const turnMethodOf = (input: ActorIn): string =>
  input._tag === "Invoked" ? String(input.message._tag)
    : input._tag === "Began" ? "start"
    : input.path.length > 0 ? input.path[0]!
    : "slot" in input ? input.slot : ""

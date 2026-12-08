/**
 * Timers: a core capability every provider supplies (a durable sleep on
 * Golem, an alarm on Cloudflare, a timer here). An actor waits by
 * requesting `Timer.Sleep` like any function, for example to race a
 * timeout against an approval; it is not one of the actor's requirements,
 * because the provider always provides it.
 */
import { Schema } from "effect"
import { defineCore } from "./internal/function.js"

/** Sleep for a while; succeeds when the time has passed. */
export const Sleep = defineCore("shem.sleep", {
  description: "Wait for a duration",
  argument: { millis: Schema.Number }
})

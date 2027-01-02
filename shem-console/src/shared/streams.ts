/**
 * What the console's long-lived streams add to their request (ticket 559): Shem's `?events`, which the web backend's
 * feeds (src/web/feeds.ts) and the terminal's client (src/core/client.ts, through src/tui/client.ts) follow. A quiet
 * application's stream sends nothing for as long as it is quiet, and both runtimes end a body silent for 300 s:
 * Node's `fetch` (undici, `UND_ERR_BODY_TIMEOUT`) and Bun's (its idle timeout, `TimeoutError`). So that request
 * alone is sent with a dispatcher with no body timeout (Node's; Bun ignores it) and `timeout: false` (Bun's; Node
 * ignores it). Every other request keeps each runtime's defaults, and nothing is set globally.
 */
import { Agent } from "undici"

let agent: Agent | undefined

/** The events request's extra fields, the one dispatcher made on first use. */
export const streamInit = (): { readonly dispatcher: Agent; readonly timeout: false } =>
  ({ dispatcher: agent ??= new Agent({ bodyTimeout: 0 }), timeout: false })

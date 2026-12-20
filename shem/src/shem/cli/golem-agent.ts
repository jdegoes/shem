/**
 * An actor's Golem agent, named as shem-golem names it (its README): shared by `shem restart` on a Golem environment
 * and `serve`'s one-actor restart on golem-local (versions.ts). The CLI may not import the provider, so the names are
 * rebuilt here.
 */
import { createHash } from "node:crypto"

/** An actor type's Golem agent type: `Shem` and its name in PascalCase (shem-golem's `agentName`). */
export const golemAgentName = (actor: string): string =>
  "Shem" + actor.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join("")
/** An agent id as Golem renders it: `Type("param")`, U+007F to U+009F escaped as `\u00xx` (shem-golem's `agentIdText`). */
const idText = (type: string, param: string) =>
  `${type}(${JSON.stringify(param).replace(/[\u007f-\u009f]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))})`
/** The most bytes Golem takes in an agent id (shem-golem's `MAX_AGENT_ID`). */
const MAX_AGENT_ID = 512
/** The agent id of an actor: its key, or `h:<sha256 of the key>` when the id would pass Golem's limit (shem-golem's
 *  `agentKey`). */
export const golemAgentId = (actor: string, key: string): string => {
  const type = golemAgentName(actor)
  const whole = idText(type, key)
  return new TextEncoder().encode(whole).length > MAX_AGENT_ID ? idText(type, `h:${createHash("sha256").update(key).digest("hex")}`) : whole
}

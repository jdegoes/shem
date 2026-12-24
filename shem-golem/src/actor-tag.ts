/**
 * Decision 672: an actor type's Shem name, carried in its `deliver` method's description, a structured field written
 * and read by this module alone. The deploy's move (update-agents.mjs) reads it from an actor type's metadata to derive
 * the keys of that actor's wakers (`sha256([actor, key, i])`), as the agent type name, the name in Pascal case, does
 * not give the name back. scripts/actor-tag-check.mjs checks that every actor of the application's tag parses back to
 * its name, and that the actor's agent definition writes it so.
 */
export const ACTOR_TAG = "Deliver one Shem wire to the actor "
/** The `deliver` description of the actor `name`'s agent type. */
export const actorTag = (name: string): string => `${ACTOR_TAG}${JSON.stringify(name)}`
/** The actor name an `actorTag` description carries; undefined for any other text. */
export const actorOfTag = (description: unknown): string | undefined => {
  if (typeof description !== "string" || !description.startsWith(ACTOR_TAG)) return undefined
  try {
    const name: unknown = JSON.parse(description.slice(ACTOR_TAG.length))
    return typeof name === "string" ? name : undefined
  } catch {
    return undefined
  }
}

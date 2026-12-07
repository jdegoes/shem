/** Actors: definitions, implementations, clients (the factory methods), ids. */
export { define, upsert } from "./internal/actor.js"
import { idSchema as idSchemaOne } from "./internal/actor.js"
export { implement } from "./internal/implement.js"
export { create, client, idOf, requirements } from "./internal/launch.js"
import { attach as attachOne } from "./internal/launch.js"
import type { Effect, Schema } from "effect"
import type { ShemProvider } from "./internal/launch.js"
import type { ActorUnion, UnionAvailable, UnionClient, UnionIds } from "./internal/union.js"
import { attachUnion, isUnion, unionIdSchema } from "./internal/union.js"
type PartsOf<U> = U extends ActorUnion<string, infer R> ? R : never
/** Virtual unions of actors (decisions 332 and 338). */
export { taggedUnion, cases } from "./internal/union.js"
export type { ActorUnion as Union, UnionClient, UnionIds, UnionMethods, UnionAvailable, UnionPart, UnionParts } from "./internal/union.js"
/**
 * Attach to a running actor by its id: its client. A virtual union of actors (`Actor.taggedUnion`)
 * is attached at the record of its parts' ids, each part at its own.
 */
export const attach: {
  <U>(u: U & ActorUnion<string, any>): (ids: UnionIds<PartsOf<U>>) => Effect.Effect<UnionClient<PartsOf<U>>, never, ShemProvider | UnionAvailable<PartsOf<U>>>
} & typeof attachOne = ((d: never) => isUnion(d) ? attachUnion(d) : attachOne(d)) as never
/** The Schema of an actor's ids; of a union's, the record of its parts' id Schemas. */
// (the union's signature first, unconstrained: an instantiation expression, `typeof Actor.idSchema<D>`, keeps every
// signature its argument fits, and `ReturnType` reads the last, the actor's)
export const idSchema: {
  <U>(u: U & ActorUnion<string, any>): Schema.Codec<UnionIds<PartsOf<U>>, unknown>
} & typeof idSchemaOne = ((d: never) => isUnion(d) ? unionIdSchema(d) : idSchemaOne(d)) as never
export type { ActorDefinition as Definition, ActorId as Id, Method, UpsertId } from "./internal/actor.js"
export type { ActorImpl as Implementation, AnyImplementation } from "./internal/implement.js"
export { messages, messageSchema, methodClient, messageClient } from "./internal/forms.js"
export type { Message, MessageOf, Messages, RecordOf, SumOf, Call, MethodClient, MessageClient, Result as ResultOf, Error as ErrorOf } from "./internal/forms.js"
export type { ActorAvailable as Available, ProvidedActor as AvailableOf, NeedsOf, Client, Create, Requirements } from "./internal/launch.js"
export { methodTool as tool, methodTools as tools } from "./internal/tools.js"
/** Actors' methods composed as functions (decision 337). */
export { methodFn as fn, provide } from "./internal/compose.js"
export type { MethodArgument, MethodFn, Route } from "./internal/compose.js"

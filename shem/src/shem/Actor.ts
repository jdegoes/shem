/** Actors: definitions, implementations, clients (the factory methods), ids. */
export { define, upsert } from "./internal/actor.js"
export { idSchema } from "./internal/actor.js"
export { implement } from "./internal/implement.js"
export { create, client, attach, idOf, requirements } from "./internal/launch.js"
/** Virtual unions of actors' clients (decisions 332, 338 and 346). */
export { taggedUnion, cases } from "./internal/union.js"
export type { UnionClient, UnionPart, UnionParts } from "./internal/union.js"
export type { ActorDefinition as Definition, ActorId as Id, Method, UpsertId } from "./internal/actor.js"
export type { ActorImpl as Implementation, AnyImplementation } from "./internal/implement.js"
export { messages, messageSchema, methodClient, messageClient } from "./internal/forms.js"
export type { Message, MessageOf, Messages, RecordOf, SumOf, Call, MethodClient, MessageClient, Result as ResultOf, Error as ErrorOf } from "./internal/forms.js"
export type { ActorAvailable as Available, ProvidedActor as AvailableOf, NeedsOf, Client, ClientNeeds, Create, Requirements } from "./internal/launch.js"
export { methodTool as tool, methodTools as tools } from "./internal/tools.js"
/** Actors' methods composed as functions (decision 337). */
export { methodFn as fn } from "./internal/compose.js"
/** Interception of actors: of clients (virtual, decision 347) and implementations (physical, decision 349). */
export { actorAfter as after, actorAfterAll as afterAll, actorBefore as before, actorBeforeAll as beforeAll, actorIntercept as intercept, actorInterceptAll as interceptAll } from "./internal/intercept.js"
export type { AfterAllArgument, AfterAllSig, AfterArgument, AfterSig, AroundAll, BeforeAfter, BeforeAllSig, BeforeSig, InterceptedClient } from "./internal/intercept.js"
export type { MethodArgument, MethodFn } from "./internal/compose.js"

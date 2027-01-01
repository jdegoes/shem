// The edit of built core's `throughTable` (dist/src/shem/internal/launch.js) that gives a kept run its caller's context
// again (ticket 297), shared by core's and the providers' mutant batches: core's kept-services and self-attach batches,
// and Cluster's, which apply it to their installed core. `omitted`: the services left out of the caller's context, as
// written in launch.js (["IdempotencyKey", "KeyGiven", "OwnRun"], decision 815's clause as it was; without "OwnRun",
// the caller's run passed on too, ticket 283's callee-sees-callers-run).
export const callerContextRestored = (omitted) => [
  ["    const pick = Effect.map(Effect.all([callKey, Effect.service(OwnRun)]), ([{ key, keyed }, own]) => !keyed || once === undefined ? here()",
    "    const pick = Effect.flatMap(Effect.context(), (caller) => Effect.map(Effect.all([callKey, Effect.service(OwnRun)]), ([{ key, keyed }, own]) => !keyed || once === undefined ? here()"],
  ["            : once(keptRun(svc, p.pipe(Option.match({ onNone: () => [], onSome: (q) => q.hostFunctions?.() ?? [] })), p.pipe(Option.match({ onNone: () => [], onSome: (q) => q.hostActors?.() ?? [] }))), argument));",
    `            : once(withServices(svc, Context.omit(${omitted.join(", ")})(caller)), argument)));`]
]
// The edit of built core's `keptRun` that gives a kept run no evidence of its host's actors (ticket 297, SK5's `pair`
// on 12-31): its function clients only, so a run that calls an actor hosted beside it, not provided to its build, finds
// no `Actor.Available` for it. Shared by core's and Cluster's kept-services batches.
export const hostActorsDropped = () => [
  ["    for (const d of actors)\n        services = Context.add(services, actorKey(d.name), { definition: d });\n", ""]
]

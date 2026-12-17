// test/cli-app.ts's application in the form without its provider (ticket 57): `Cli.app(definitions,
// implementations)`, the Layer requiring `ShemProvider` and nothing else, so the command chooses the provider
// (`--provider`, test/cli.ts CLI18). Also the type checks of the two forms (a missing implementation, or another
// requirement, does not compile).
import { Context, Layer } from "effect"
import { ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"
import { Boom, Countdown, Counter, Double, Greet, implementations, Ticker, Whose } from "./cli-app.js"

export default Cli.app([Counter, Ticker, Greet, Boom, Countdown, Double, Whose], implementations)

// correct: an application whose implementations need nothing, not even the provider (functions only)
export const functionsOnly = Cli.app([Greet], Layer.empty as unknown as Layer.Layer<Cli.Implements<typeof Greet>>)
class Clock extends Context.Service<Clock, { readonly now: () => number }>()("test/Clock") {}
declare const needsClock: Layer.Layer<Cli.Implements<typeof Greet>, never, ShemProvider.ShemProvider | Clock>
// @ts-expect-error implementations requiring anything but the provider (a clock): the command supplies only the provider
export const otherRequirement = () => Cli.app([Greet], needsClock)
declare const greetOnly: Layer.Layer<Cli.Implements<typeof Greet>, never, ShemProvider.ShemProvider>
// @ts-expect-error a listed function the implementations do not implement (Counter): it does not compile, as with the provider
export const missingImplementation = () => Cli.app([Greet, Counter], greetOnly)
// correct: implementations of exactly the listed definitions
export const exactly = () => Cli.app([Greet], greetOnly)
// correct: the same implementations, the provider added, are the form with its provider
export const withProvider = () => Cli.app([Greet], greetOnly.pipe(Layer.provideMerge(ShemProvider.memory)))

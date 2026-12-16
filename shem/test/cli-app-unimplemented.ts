// An application whose Layer implements nothing it lists (a JavaScript module, unchecked, would compile so): the
// `shem` command says it did not start (test/cli.ts).
import { Layer } from "effect"
import { ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"
import { Counter, Greet } from "./cli-app.js"

export default Cli.app([Greet, Counter], ShemProvider.memory as Layer.Layer<never> as never)

/** Modes: a mode with behavior of its own, `Mode.make({ … })`, among a machine's `modes` (decision 373). A mode that
 *  only holds data is written as its Schema; a mode that is a call, as the definition it calls. */
export { mode as make } from "./internal/implement.js"

/** Durable invocations: receipts and re-attaching. A method call's
 *  `.submit(argument)` starts it durably and returns a `Receipt`;
 *  `Invocation.attach(D)(receipt)` gets the call back, from any process
 *  sharing the provider's store. */
export { attachInvocation as attach, receiptSchema } from "./internal/launch.js"
export type { Receipt } from "./internal/launch.js"

/** Durable invocations: receipts, re-attaching and cancelling. A method call's
 *  `.submit(argument)` starts it durably and returns a `Receipt`;
 *  `Invocation.attach(D)(receipt)` gets the call back, from any process
 *  sharing the provider's store, while the invocation runs and for its
 *  retention after its end (`ShemProvider.ReceiptRetention`, 24 hours
 *  unless set); after that, or for a receipt never submitted, the
 *  attached call fails with `ReceiptNotFound`. `Invocation.cancel(D)(receipt)`
 *  interrupts it and answers how it ended (`Cancelled`, ticket 70). A call's
 *  `.triggerAt(at, argument)` answers a `TimerRef`;
 *  `Invocation.cancelTimer(ref)` drops it before it fires (`TimerCancelled`,
 *  ticket 71). */
export { attachInvocation as attach, cancelInvocation as cancel, cancelTimer, receiptSchema, ReceiptNotFound, withRetention } from "./internal/launch.js"
export type { Receipt } from "./internal/launch.js"
export type { AttachedCall } from "./internal/forms.js"
export type { Cancelled, CancelEnd } from "./internal/cancel.js"
export { isTimerRef } from "./internal/timers.js"
export type { TimerCancelled, TimerRef } from "./internal/timers.js"

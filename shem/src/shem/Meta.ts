/**
 * Provider-specific metadata on definitions, extended by declaration
 * merging (as Effect Schema's annotations are):
 *
 *     declare module "shem/meta" {
 *       interface Signature { readonly golem?: { readonly retries?: number } }
 *     }
 *     Fn.define("price", { ..., meta: { golem: { retries: 3 } } })
 *
 * Shem's core ignores it; a provider reads the parts it owns.
 */
/** Metadata on a function or a method. */
export interface Signature {}
/** Metadata on a function only (say a provider's policy for its calls; decision 278). */
export interface Function {}
/** Metadata on an actor definition. */
export interface Actor {}

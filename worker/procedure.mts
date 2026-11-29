// What each of the Worker's procedures (api.mts) reads, and the checks they share: the request as Hono has it once the
// API's middleware has run, read through bruh/rpc's `context()` before the procedure first awaits; arguments as a
// schema makes them or refused with what's wrong with them; and a bound on how much one address asks a minute. A
// refusal a person can expect is a procedure's value (social.mts's REFUSALS); any other is a thrown Response, whose
// words the page gets as they are, in bruh/rpc's Refused

import type { Context } from "hono"
import type { StandardSchemaV1 } from "@standard-schema/spec"
import * as v from "valibot"
import { context } from "bruh/rpc"
import { describeIssues } from "../src/shared/json.mts"
import type { Env } from "./env.mts"
import type { Credential } from "./session.mts"

/** The device a procedure was asked as, once it's known, whose cookie is renewed with the answer (api.mts) */
export type Worker = { Bindings: Env, Variables: { credential?: Credential } }

export type Call = Context<Worker>

/** The call a procedure is running for, which it reads before it first awaits */
export const call = () =>
  context<{ c: Call }>().c

/** A call refused with words the page shows as they are, to throw, where it isn't one a person can expect */
export const refused = (words: string, status: number) =>
  new Response(words, { status })

/** A procedure's argument as a schema makes it, or refused, saying what's wrong with it. A schema here is synchronous */
export const parsed = <S extends v.GenericSchema>(schema: S, value: unknown): v.InferOutput<S> => {
  const result = schema["~standard"].validate(value) as StandardSchemaV1.Result<v.InferOutput<S>>
  if (result.issues)
    throw refused(describeIssues(result.issues), 400)
  return result.value
}

const Count = v.pipe(v.number(), v.safeInteger(), v.minValue(0))

/**
 * What a queue of proposals sends (bruh/propose's `toSend`): who it proposes as, what it needs no answer about, and
 * its pending commands, numbered, each its decider's to parse, so one it won't take is refused alone
 */
export const Sent = v.object({
  as:        v.optional(v.pipe(v.string(), v.maxLength(64))),
  acked:     Count,
  proposals: v.array(v.object({ n: Count, command: v.unknown() }))
})

/**
 * Only so many asks a minute from one address, by the Rate Limiting binding where it's bound, since any client can
 * mint device ids. Counted per Cloudflare location, so it bounds one client rather than accounting exactly
 */
export const limit = async (c: Call, words: string) => {
  const address = c.req.header("cf-connecting-ip")
  if (c.env.RATE_LIMIT && address && !(await c.env.RATE_LIMIT.limit({ key: address })).success)
    throw refused(words, 429)
}

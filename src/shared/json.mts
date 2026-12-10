// Fetching JSON, which the pages, the Worker, and the build all do the same way. Given a schema (any Standard Schema,
// https://standardschema.dev), the answer is checked against it, so a file or answer of the wrong shape fails where
// it's fetched, like a failed fetch, rather than wherever it's first misread. Given a format (format.mts), which data
// of our own making that outlives its code goes by, it's read as that says: an older version upgraded, and a newer
// one refused as newer, apart from one that's wrong. Ours are Valibot's, and the helpers below are the few every
// boundary shares

import * as v from "valibot"
import type { StandardSchemaV1 } from "@standard-schema/spec"
import { type Format, read } from "./format.mts"

/** What JSON is checked by: a schema, or a format, for what says its version */
export type By<T> = StandardSchemaV1<unknown, T> | Format<T>

// Issues named in an error, of however many
const NAMED = 3

/** What a check found wrong, on one line: the first few issues, each where it was, if anywhere, and what */
export const describeIssues = (issues: readonly StandardSchemaV1.Issue[]) =>
  issues.slice(0, NAMED).map(({ path, message }) => {
    const at = path?.map(part => String(typeof part === "object" ? part.key : part)).join(".")
    return at ? `${at}: ${message}` : message
  }).join("; ") + (issues.length > NAMED ? `; and ${issues.length - NAMED} more` : "")

/** Whether an error says data is of a newer version than the code reading it knows, which no retry changes */
export const isNewerFormat = (error: unknown) =>
  error instanceof DOMException && error.name === "VersionError"

/**
 * A value as a schema or a format makes it, or an error saying where it came from and what's wrong with it: a
 * VersionError where it's of a newer version than its format reads
 */
export const checked = async <T,>(by: By<T>, value: unknown, from: string | URL): Promise<T> => {
  const result = "upgrades" in by ? read(by, value) : await by["~standard"].validate(value)
  if ("newer" in result)
    throw new DOMException(`${from} is of version ${result.newer}, newer than this reads`, "VersionError")
  if ("issues" in result && result.issues)
    throw new Error(`Unexpected JSON from ${from}: ${describeIssues(result.issues)}`)
  return (result as { value: T }).value
}

/**
 * A response's JSON, as its schema or format makes it if it has one, or an error saying what it answered instead,
 * caused by the response where it wasn't ok, for its status and headers
 */
export const readJson = async <T = unknown,>(response: Response, by?: By<T>, from: string | URL = response.url): Promise<T> => {
  if (!response.ok)
    throw new Error(`${response.status} from ${from}`, { cause: response })
  const body: unknown = await response.json()
  return by ? checked(by, body, from) : body as T
}

/** What a URL answers with as JSON, as its schema or format makes it if it has one, or an error saying what it answered instead */
export const getJson = async <T = unknown,>(url: string | URL, { schema, ...init }: RequestInit & { schema?: By<T> } = {}): Promise<T> =>
  readJson(await fetch(url, init), schema, url)

/** A value as gzipped JSON, as the Worker keeps what it stores */
export const gzipJson = async (value: unknown) =>
  new Uint8Array(await new Response(new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer())

/** What gzipped JSON holds, from its bytes, which may come in parts */
export const gunzipJson = async (...parts: Uint8Array<ArrayBuffer>[]): Promise<unknown> =>
  JSON.parse(await new Response(new Blob(parts).stream().pipeThrough(new DecompressionStream("gzip"))).text())

const isObject = (value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** An array, its items taken on trust, for a big one of our own making that isn't worth checking item by item */
export const arrayOf = <T,>() =>
  v.custom<T[]>(Array.isArray, "Expected an array")

/** An object, likewise taken on trust past being one */
export const objectOf = <T,>() =>
  v.custom<T>(isObject, "Expected an object")

/** An array of whichever of its items fit, so a change upstream shows less rather than garbage */
export const usable = <S extends v.GenericSchema,>(item: S) =>
  v.pipe(
    v.array(v.unknown()),
    v.transform(items => items.flatMap(value => {
      const result = v.safeParse(item, value)
      return result.success ? [result.output] : []
    }))
  )

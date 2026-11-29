// What a page's <head> says of its build, the release manifest the page, the service worker and the Worker all go
// by, is read by bruh (bruh/sw/manifest): the release, the code the page runs, and the data files it loads by name.
// What's here is the schema of what a data file asks the cache to keep beyond itself, bruh's Retain, checked as the
// tiles' and the style's files are read (src/map/basemap/)

import * as v from "valibot"

export * from "bruh/sw/manifest"

/**
 * What a data file asks the cache to keep beyond itself:
 * - required: files it can't work without, staged with it before its page is kept, like the map style's style.json
 * - files: files kept if they're cached, like the dining, courses and prerequisites indexes', which load as they're opened
 * - folders: whole folders by path prefix, like the tiles' and the style's
 */
export const Retain = v.object({ required: v.optional(v.array(v.string())), files: v.optional(v.array(v.string())), folders: v.optional(v.array(v.string())) })
export type Retain = v.InferOutput<typeof Retain>

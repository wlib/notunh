// The prerequisites and programs on a page: the files the index names (src/programs/prereqs.json, which a page's head
// names, through latest in src/shell/build.mts), each loaded only once a course or a program is opened, so none holds
// up a page's first load, as the courses' terms are (src/courses/browser/terms.mts). Each is named by its content, so
// immutable (src/shell/observed.mts), and loaded as a resource (bruh/time)

import { type Read, r } from "bruh/reactive"
import { type Observed, resource } from "bruh/time"
import { Prereqs, type PrereqsIndex } from "../prereqs.mts"
import { Program, Programs } from "../program.mts"
import { LOADING, immutable, jsonOf, loadFile } from "../../shell/observed.mts"

const PREREQS = loadFile(jsonOf(Prereqs), () => {})
const PROGRAMS = loadFile(jsonOf(Programs), () => {})
const PROGRAM = jsonOf(Program)

/** Whichever index is newest, once `isWanted` first holds */
const once = (index: Read<PrereqsIndex>, isWanted: Read<boolean>) => {
  let wanted = false
  return r(() => (wanted ||= isWanted.value) ? index.value : undefined)
}

/** The prerequisites of whichever index is newest, loaded once `isWanted` first holds; undefined until they load */
export const createPrereqs = (index: Read<PrereqsIndex>, isWanted: Read<boolean>) => {
  const prereqs = resource(once(index, isWanted), async (index, signal): Promise<Prereqs | undefined> =>
    index && (index.file ? PREREQS(index.file, signal) : { fetched: index.fetched, courses: {} }),
    LOADING
  )
  return r(() => prereqs.last.value?.value)
}

/** What's loaded of a file, and whether it's failing to load meanwhile, which it's tried again for */
const loadedOf = <T,>(observed: Observed<T>) =>
  ({ value: r(() => observed.last.value?.value), hasFailed: r(() => observed.error.value !== undefined) })

/**
 * The list of programs of whichever index is newest, loaded once `isWanted` first holds: undefined until it loads,
 * null if there's none, and whether it's failing meanwhile
 */
export const createPrograms = (index: Read<PrereqsIndex>, isWanted: Read<boolean>) =>
  loadedOf(resource(once(index, isWanted), async (index, signal): Promise<Programs | null | undefined> =>
    index && (index.programs ? PROGRAMS(index.programs, signal) : null),
    LOADING
  ))

/**
 * A program's file, loaded once read, however many tries it takes, until the scope it's made in ends: undefined until
 * then, and whether it's failing meanwhile
 */
export const createProgram = (file: string) =>
  loadedOf(immutable(r(file), PROGRAM, () => {}))

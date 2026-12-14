// Routes sharing a street drawn side by side like a transit diagram, rather than on top of each other, one lane per
// route whichever way it goes

import { indexBoxes } from "../../geo/boxes.mts"
import { alongSegment } from "../../geo/lines.mts"
import { type Coordinates, type Meters, angleBetween, bearing, frame, segmentMeters } from "../../geo/projection.mts"

const STEP = 12     // m between points once resampled, the resolution lanes change at
const NEAR = 18     // m, lines this close along the same street share it
const PARALLEL = 35 // degrees, lines crossing at more than this only meet at an intersection
const MIN_RUN = 8   // segments, shorter lane changes are noise where routes merge and split
const TAPER = 30    // m a lane change slides across over, eased in and out
const FINE = 3      // m between points within a slide, so it curves rather than bends
// Lanes are ordered across a street as seen facing along it in a direction folded into [AXIS, AXIS + 180), so every
// route on the street agrees on the order. A street running along the fold could fall either side of it. Of the folds
// tried against Durham's routes, this one crosses and overlaps them least
const AXIS = 152 // degrees

export type Strand = {
  route: string,
  coordinates: Coordinates[]
}

/** A strand's lane, as how many lanes to the right of its own direction it runs at each of its points */
export type LaneSlots = {
  route: string,
  points: Coordinates[],
  slots: number[]
}

/** A piece of a strand's lane at one slot, which a map pushes over on screen by that many line widths */
export type Lane = {
  route: string,
  /** Fractional within a slide from one slot to the next */
  slot: number,
  /** One short step of a slide, rather than a run between them */
  isSliding: boolean,
  coordinates: Coordinates[]
}

/** Points no further than STEP apart along a line */
const resample = (coordinates: Coordinates[]) => {
  const points = [coordinates[0]]
  for (let i = 1; i < coordinates.length; i++) {
    const [a, b] = [coordinates[i - 1], coordinates[i]]
    const steps = Math.ceil(segmentMeters(a, b) / STEP)
    for (let step = 1; step <= steps; step++)
      points.push([a[0] + (b[0] - a[0]) * step / steps, a[1] + (b[1] - a[1]) * step / steps])
  }
  return points
}

type Segment = {
  strand: number,
  index:  number,
  /** Meters east and north of the origin */
  a: Meters,
  b: Meters,
  bearing: number
}

const distanceToSegment = ([px, py]: Meters, { a: [ax, ay], b: [bx, by] }: Segment) => {
  const [dx, dy] = [bx - ax, by - ay]
  const t = alongSegment(px - ax, py - ay, dx, dy)
  return Math.hypot(ax + t * dx - px, ay + t * dy - py)
}

/** Merges runs shorter than MIN_RUN into their longer neighbor */
const smooth = (slots: number[]) => {
  const runs: { slot: number, length: number }[] = []
  for (const slot of slots)
    if (runs.at(-1)?.slot === slot)
      runs.at(-1)!.length++
    else
      runs.push({ slot, length: 1 })

  for (let i = 0; i < runs.length; i++) {
    const neighbors = [runs[i - 1], runs[i + 1]].filter(Boolean)
    if (runs[i].length >= MIN_RUN || !neighbors.length)
      continue
    runs[i].slot = neighbors.reduce((a, b) => a.length >= b.length ? a : b).slot
  }
  return runs.flatMap(({ slot, length }) => Array(length).fill(slot) as number[])
}

/** Each strand resampled, with the routes alongside each of its segments */
export type Corridors = {
  strand: Strand,
  points: Coordinates[],
  /** The routes alongside each segment */
  segments: ReadonlySet<string>[]
}[]

/** Finds which routes share the street along each stretch of each strand, the slow part, done once */
export const measureCorridors = (strands: Strand[]): Corridors => {
  const resampled = strands.map(strand => resample(strand.coordinates))
  const { toMeters } = frame(resampled.flat()[0] ?? [0, 0])
  const byStrand = resampled.map((points, strand) =>
    points.slice(1).map((point, index): Segment =>
      ({ strand, index, a: toMeters(points[index]), b: toMeters(point), bearing: bearing(points[index], point) })
    )
  )
  const segments = byStrand.flat()

  // Segments indexed by their boxes, so only nearby ones get compared. The index exists whenever a segment does
  const index = indexBoxes(segments.map(({ a, b }) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]))

  const alongside = (segment: Segment) => {
    const middle: Meters = [(segment.a[0] + segment.b[0]) / 2, (segment.a[1] + segment.b[1]) / 2]
    const routes = new Set([strands[segment.strand].route])
    for (const i of index!.search(middle[0] - NEAR, middle[1] - NEAR, middle[0] + NEAR, middle[1] + NEAR)) {
      const other = segments[i]
      // A strand's own neighboring segments aren't another pass along the street
      if (other.strand === segment.strand && Math.abs(other.index - segment.index) * STEP < 4 * NEAR)
        continue
      if (distanceToSegment(middle, other) > NEAR)
        continue
      const angle = angleBetween(segment.bearing, other.bearing)
      if (angle <= PARALLEL || angle >= 180 - PARALLEL)
        routes.add(strands[other.strand].route)
    }
    return routes
  }

  return strands.map((strand, i) => ({
    strand,
    points: resampled[i],
    segments: byStrand[i].map(alongside)
  }))
}

/** Points and their slots, with each change of slot eased over TAPER meters, at points FINE apart within the slide */
const taper = (points: Coordinates[], slots: number[]) => {
  const along = [0]
  for (let i = 1; i < points.length; i++)
    along.push(along[i - 1] + segmentMeters(points[i - 1], points[i]))
  // A change between two segments is centered on the point they share
  const changes = slots.flatMap((slot, i) => i && slot !== slots[i - 1] ? [{ at: along[i], by: slot - slots[i - 1] }] : [])
  let nextChange = 0
  let settled = slots[0] ?? 0
  const slotAt = (meters: number) => {
    while (nextChange < changes.length && changes[nextChange].at + TAPER / 2 <= meters)
      settled += changes[nextChange++].by
    let slot = settled
    for (let i = nextChange; i < changes.length && changes[i].at - TAPER / 2 < meters; i++) {
      const { at, by } = changes[i]
      const t = (meters - at) / TAPER + 0.5
      slot += by * t * t * (3 - 2 * t)
    }
    return slot
  }

  const tapered: Pick<LaneSlots, "points" | "slots"> = { points: [], slots: [] }
  points.forEach((point, i) => {
    const [from, to] = [along[i], along[i + 1]]
    const initial = slotAt(from)
    const change = changes[nextChange]
    const isSliding = to !== undefined && change && to > change.at - TAPER / 2
    const steps = isSliding ? Math.ceil((to - from) / FINE) : 1
    for (let step = 0; step < steps; step++) {
      const t = step / steps
      const next = points[i + 1] ?? point
      tapered.points.push([point[0] + (next[0] - point[0]) * t, point[1] + (next[1] - point[1]) * t])
      tapered.slots.push(step === 0 ? initial : slotAt(from + ((to ?? from) - from) * t))
    }
  })
  return tapered
}

/**
 * The shown routes' strands, each at a slot across the street at every point: in the given order among the routes
 * alongside, flipped for strands facing against the axis, and easing from one slot to the next
 */
export const laneSlots = (corridors: Corridors, shown: ReadonlySet<string>, order: string[]): LaneSlots[] => {
  const rank = new Map(order.map((route, i) => [route, i]))
  const byRank = (a: string, b: string) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0)

  return corridors
    .filter(({ strand }) => shown.has(strand.route))
    .map(({ strand: { route }, points, segments }) => {
      const present = segments.map(alongside => [...alongside].filter(other => shown.has(other)).sort(byRank))
      // Stretches with the same routes alongside, each facing along the axis or against it as a whole
      const slots: number[] = []
      for (let start = 0, end = 1; start < segments.length; start = end++) {
        while (end < segments.length && present[end].join() === present[start].join())
          end++
        const isWithAxis = ((bearing(points[start], points[end]) - AXIS) % 360 + 360) % 360 < 180
        // Left to right facing along the axis, so flipped for strands going the other way
        const position = present[start].indexOf(route) - (present[start].length - 1) / 2
        slots.push(...Array<number>(end - start).fill(isWithAxis ? position : -position))
      }
      return { route, ...taper(points, smooth(slots)) }
    })
}

/**
 * Each strand's lane in pieces at one slot each: runs between slides, and a step for each pair of points within a
 * slide. Each step is a fraction of a lane over from the last, and round caps join them without a seam
 */
export const lanePieces = (lanes: LaneSlots[]): Lane[] =>
  lanes.flatMap(({ route, points, slots }) => {
    const pieces: Lane[] = []
    for (let i = 1; i < points.length; i++) {
      const slot = (slots[i - 1] + slots[i]) / 2
      const last = pieces.at(-1)
      if (last?.slot === slot)
        last.coordinates.push(points[i])
      else
        pieces.push({ route, slot, isSliding: slots[i - 1] !== slots[i], coordinates: [points[i - 1], points[i]] })
    }
    return pieces
  })

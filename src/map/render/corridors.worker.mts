// The routes' corridors, measured off the main thread (layers.mts), as it's the longest task of the map's start on a
// slow phone: given a timetable's strands, answers with their corridors, once

import { type Strand, measureCorridors } from "./corridors.mts"

self.addEventListener("message", ({ data }: MessageEvent<Strand[]>) => {
  self.postMessage(measureCorridors(data))
})

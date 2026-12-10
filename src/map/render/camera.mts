// Keeping the camera clear of the panel, following the page shown, and the screen's scale

import { type Read, watch } from "bruh/reactive"

/** Meters a screen pixel spans at a latitude and zoom, for maplibre's 512 px tiles */
export const metersPerPixel = (lat: number, zoom: number) =>
  40_075_016.686 * Math.cos(lat * Math.PI / 180) / 512 / 2 ** zoom

export type Rect = { top: number, bottom: number, left: number, right: number, width: number, height: number }

export type Padding = { top: number, bottom: number, left: number, right: number }

/**
 * Pads the side of the map the panel covers least of, wherever the CSS put it, by what it covers and the margin. The
 * margin on each end of that side's axis is no more than a quarter of what the panel leaves of it, so however little
 * that is, as the band a tall sheet leaves, half of it is still there to frame in
 */
export const coveredPadding = (area: Rect, panel: Rect, margin = 48): Padding => {
  const padding = { top: margin, bottom: margin, left: margin, right: margin }
  if (
    panel.right <= area.left || panel.left >= area.right ||
    panel.bottom <= area.top || panel.top >= area.bottom
  )
    return padding

  const covered = {
    left:   (panel.right - area.left) / area.width,
    right:  (area.right - panel.left) / area.width,
    top:    (panel.bottom - area.top) / area.height,
    bottom: (area.bottom - panel.top) / area.height
  }
  const side = (Object.keys(covered) as (keyof typeof covered)[])
    .reduce((a, b) => covered[a] <= covered[b] ? a : b)
  const isAcross = side === "left" || side === "right"
  const length   = isAcross ? area.width : area.height
  const share    = Math.min(1, covered[side])
  const kept     = Math.min(margin, length * (1 - share) / 4)
  const ends     = isAcross ? ["left", "right"] as const : ["top", "bottom"] as const
  for (const end of ends)
    padding[end] = kept
  padding[side] += share * length
  return padding
}

/** Shows something with the camera, kept clear of the panel by the padding it's given */
export type Show = (intent: (padding: Padding) => void) => void

/**
 * What the camera should show, kept clear of the panel: where the sheet is headed, as it says (`covering`, from
 * src/map/ui/sheet.mts), else the side panel as it is. It's framed as it's asked for, and again whenever the sheet
 * heads for another detent or the map or a side panel changes size, while its page is the one shown (`shown`) and
 * until the map is touched, which lets go of it. And the padding that keeps the camera clear of the panel now, for
 * what follows something of its own
 */
export const framing = (container: HTMLElement, panel: HTMLElement, covering: Read<Rect | undefined>, shown: () => string) => {
  const padding = () =>
    coveredPadding(container.getBoundingClientRect(), covering.peek() ?? panel.getBoundingClientRect())
  let intent: { view: string, apply: (padding: Padding) => void, padding?: string } | undefined
  let pending = 0
  const frame = () => {
    pending = 0
    if (intent?.view !== shown())
      return void (intent = undefined)
    const now = padding()
    // The same padding again frames the same, so only moves the camera along with what it's showing, as a bus
    const key = Object.values(now).join()
    if (key === intent.padding)
      return
    intent.padding = key
    intent.apply(now)
  }
  // By the next frame, once everything that moved has laid out, and once however much moved
  const reframe = () => {
    pending ||= requestAnimationFrame(frame)
  }
  // A sheet's own box changes size as it slides and rests, which says nothing of where it's headed, so only a side
  // panel's is watched
  new ResizeObserver(() => {
    if (!covering.peek())
      reframe()
  }).observe(panel)
  new ResizeObserver(reframe).observe(container)
  watch([covering], reframe)
  for (const type of ["pointerdown", "wheel", "keydown"])
    container.addEventListener(type, () => intent = undefined, { capture: true, passive: true })
  const show: Show = apply => {
    intent = { view: shown(), apply }
    reframe()
  }
  return { show, padding }
}

/**
 * What the camera is aimed at: the view of the page shown, by its link, and what of it to show, by a key, or nothing
 * yet, as while its place or its trip is still to come
 */
export type Aim = { view: string, target?: string }

/**
 * Where the camera's aim goes next, and whether it moves: only for the page shown, once when it opens with something
 * to show, and again only when what it shows is another thing. Something gone for a moment, as a trip being planned
 * again, is still what it was, so its coming back doesn't move the map
 */
export const aimed = (held: Aim | undefined, next: Aim): { held: Aim, move: boolean } => {
  if (held?.view !== next.view)
    return { held: next, move: next.target !== undefined }
  if (next.target === undefined || next.target === held.target)
    return { held, move: false }
  return { held: next, move: true }
}

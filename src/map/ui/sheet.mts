// The panel as a bottom sheet on phones, at one of three heights to drag or tap between: down to just its header, or
// on the home its search, to leave the map, about half the screen, or taller for long directions. It's also lifted above the on-screen keyboard,
// which iOS draws over the page rather than making room for, and the page kept from scrolling under it
//
// Each detent is a height of its own, whatever the page shown: what's in the sheet never sizes it, so going from a
// long page to a short one, a field's suggestions coming and going, or a trip being planned leaves it where it was.
// Only a drag, the grabber, or something new asking a lowered sheet up moves it
//
// Its grabber and header stay put; only the body scrolls, beneath them. Dragging and scrolling are one motion, as a
// phone's own sheets have them: below tall, a pull anywhere moves the sheet, and a pull up that reaches tall runs on
// into scrolling the body; at tall, the body scrolls as ever when pulled up, and pulled down it's taken back to its
// top and the sheet comes down after, in the one pull. Its first move decides whose a touch is (owner in
// src/map/detents.mts), as the browser would otherwise scroll the body and take the touch for good. A pull up at tall
// is left to the browser, which scrolls it as it does anything, with its own momentum; a pull the sheet owns moves the
// scroll position itself, and flung, carries on by itself. Let go, it lands as src/map/detents.mts says: a flick goes
// on one detent, else the nearest
//
// It only ever moves by translate, which the compositor handles on its own. While dragged or sliding between detents,
// its box is the taller of the heights involved, slid down to show the right amount. Once still, the box is swapped
// for the detent's own height in a single frame, so no frame of the motion has to lay out or paint its content
//
// A page in it swipes back, as a phone's own stacks do: a touch whose first move is to the right, not from the
// screen's left edge, which is Safari's own swipe back, nor on a row that scrolls sideways, is the page's, which
// follows the finger by translate and, let go far enough across or flicked, slides off and goes Back (state/page.mts),
// to the page it was opened over or, from the first page this visit opened, to the home; else it springs back
//
// What it shows can be scrolled to a position before it's long enough to be there, as a page returned to loads what it
// lists, and is scrolled there as it grows, unless it's touched first

import { r, watch } from "bruh/reactive"
import { carried } from "../../shell/lifecycle.mts"
import { DETENTS, type Detent, type Owner, canSwipeBack, landing, owner, placed, releaseVelocity, swipesBack, travelOf } from "../detents.mts"
import type { Rect } from "../render/camera.mts"

// The sheet's alone: everything else asks for what it wants of it below. A reload for newer code leaves it as it was
const before = carried("detent", () => detent.peek())
const detent = r<Detent>(DETENTS.find(detent => detent === before) ?? "half")

/**
 * Where on screen the sheet covers once at rest at the detent it's at or headed for, from as soon as it's headed
 * there, so the camera frames what a page shows in the map it'll leave in sight, moving with the sheet rather than
 * after it; none while the panel is no sheet
 */
export const covering = r<Rect>()

/** Brings a lowered sheet back up, for something new in it to show */
export const raise = () => {
  if (detent.peek() === "lowered")
    detent.value = "half"
}

/** Takes the sheet as tall as it goes, for a view that wants the room */
export const expand = () => {
  detent.value = "tall"
}

/** Lowers the sheet to its header, or brings it back up: what the grabber does */
const toggle = () => {
  detent.value = detent.peek() === "lowered" ? "half" : "lowered"
}

// px, less movement than this is a tap
const SLOP = 6
// rem of the map always left above a tall sheet
const MAP_LEFT = 4
// How long a scroll position asked for waits for the content to grow long enough to reach it
const REACH_MS = 3000
// ms after the browser's own scroll last moved the content that it may be coasting still, slow as it is by its end
const COAST_MS = 500
// What a flung scroll keeps of its speed each ms, as a phone's own lists slow
const DECAY = 0.998
// px/ms, slower than which a flung scroll has stopped
const STOPPED = 0.02

const px = (value: number) => `${value}px`

/** How far down an element's translate currently has it, mid-transition included */
const translated = (element: Element) => parseFloat(getComputedStyle(element).translate.split(" ")[1] ?? "0")

/**
 * The sheet, of the panel, its grabber and header, which stay put, and its body, which scrolls, holding the content
 * as its one child; and the pages in it, whether one's shown and how it goes back, for swiping back
 */
export const makeSheet = (panel: HTMLElement, grabber: HTMLElement, header: HTMLElement, body: HTMLElement, pages: { hasPage: () => boolean, back: () => void }) => {
  const app = panel.parentElement!
  const content = body.firstElementChild as HTMLElement
  /** px of the screen's bottom the keyboard covers */
  let keyboard = 0
  /** px the content is translated down by, to stay put on screen while the box around it grows or shrinks */
  let shift = 0

  /** The panel's height at half and tall, in px, tall never under half, as the keyboard leaves less room */
  const caps = () => {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
    const room = app.clientHeight - keyboard - parseFloat(getComputedStyle(panel).getPropertyValue("--safe-top"))
    const half = Math.min(app.clientHeight * 0.45, 40 * rem, room)
    return { half, tall: Math.max(half, room - MAP_LEFT * rem) }
  }

  /**
   * px of the panel that show when lowered: its header, or on the home, down to the end of its search, wherever the
   * body's scrolled, and the room below that clears the home indicator
   */
  const loweredExtent = () => {
    const search = pages.hasPage() ? null : body.querySelector(".search-row")
    const shown = search
      ? content.offsetTop + search.getBoundingClientRect().bottom - content.getBoundingClientRect().top
      : header.offsetTop + header.offsetHeight
    return shown + parseFloat(getComputedStyle(body).paddingBottom) - keyboard
  }

  /** Where the sheet's bottom edge sits, above the keyboard */
  const floor = () => app.getBoundingClientRect().bottom - keyboard
  /** How much of the sheet shows now, mid-motion included */
  const extentNow = () => floor() - panel.getBoundingClientRect().top
  /** The box's height above the keyboard, which it reaches down behind, to the fraction of a px offsetHeight rounds */
  const box = () => panel.getBoundingClientRect().height - keyboard
  /** How far the body can scroll */
  const maxScroll = () => Math.max(0, body.scrollHeight - body.clientHeight)

  const set = (name: string, value: number) => panel.style.setProperty(name, px(value))
  // Every child's style depends on the shift, so it's only touched when it changes
  const shiftTo = (value: number) => {
    if (value !== shift)
      set("--sheet-shift", shift = value)
  }

  // The grabber only shows when the panel is a sheet
  const isSheet = () => grabber.offsetParent !== null

  /** The field of the sheet's being typed in, if one is */
  const typedIn = () => {
    const field = document.activeElement
    return field instanceof HTMLElement && panel.contains(field) && field.matches("input, textarea") ? field : undefined
  }

  /** A field to bring into sight once the sheet's at rest, as the keyboard has come up under it */
  let reveal: Element | undefined
  const revealField = () => {
    reveal?.scrollIntoView({ block: "nearest" })
    reveal = undefined
  }

  /** px of the screen the sheet shows at rest at a detent */
  const extentAt = (to: Detent, { half, tall } = caps()) =>
    to === "lowered" ? loweredExtent() : to === "tall" ? tall : half

  /** Says where the sheet covers at rest, showing so much, when that's somewhere new */
  const cover = (extent: number) => {
    const { left, right, width } = panel.getBoundingClientRect()
    const bottom = floor()
    const top = bottom - extent
    const was = covering.peek()
    if (!was || was.top !== top || was.bottom !== bottom || was.left !== left || was.right !== right)
      covering.value = { top, bottom, left, right, width, height: extent }
  }

  /** Lays the sheet out at rest for its detent: a box of that height, which only lowered keeps a translate on */
  const rest = () => {
    if (!isSheet()) {
      if (covering.peek())
        covering.value = undefined
      return
    }
    const { half, tall } = caps()
    cover(extentAt(detent.peek(), { half, tall }))
    const lowered = detent.peek() === "lowered"
    const scroll = lowered ? 0 : body.scrollTop - shift
    panel.classList.remove("moving")
    set("--sheet-max", detent.peek() === "tall" ? tall : half)
    shiftTo(0)
    // Only where the shift's folded in, or lowered's top differs: any write, the same value's too, ends a scroll in
    // flight, a smooth one or one the content's growth would carry on, and the sheet rests as its content grows
    if (Math.abs(body.scrollTop - scroll) >= 1)
      body.scrollTop = scroll
    set("--sheet-drop", lowered ? Math.max(0, box() - loweredExtent()) : 0)
    revealField()
  }

  /** Slides to the detent from wherever the sheet is now, mid-slide included, and rests once there */
  const move = () => {
    if (!isSheet())
      return
    const { half, tall } = caps()
    const to = detent.peek()
    // The content's length short of the room it keeps clear of the keyboard, which the box reaches down behind
    const length = body.scrollHeight - keyboard
    const from = extentNow()
    const cap = extentAt(to, { half, tall })
    cover(cap)
    // Where the content is on screen, as the scroll position that would put it there
    const scrolled = body.scrollTop - translated(content)
    panel.classList.remove("moving")
    set("--sheet-max", Math.max(from, cap))
    const height = box()
    const scroll = body.scrollTop
    // The box is as tall as either end of the slide
    const extent = Math.min(height, cap)
    set("--sheet-drop", height - from)
    shiftTo(scroll - scrolled)
    // Flushed, so the slide starts from here rather than from where the last one was headed
    void panel.offsetHeight
    panel.classList.add("moving")
    set("--sheet-drop", height - extent)
    // The content stays where it is unless the box can't hold that scroll position, as when it shows more
    shiftTo(scroll - (to === "lowered" ? 0 : Math.min(scrolled, length - (extent - body.offsetTop))))
    // A slide that's cut short or retargeted rejects, and the one that replaces it rests instead
    Promise.all(panel.getAnimations().map(animation => animation.finished)).then(rest, () => {})
  }

  /** Fits the sheet to new room: a slide in flight is retargeted, and at rest it's instant */
  const settle = () => panel.classList.contains("moving") ? move() : rest()

  /** px the content is scrolled down, mid-slide too */
  const scrolled = () => body.scrollTop - shift

  /**
   * A scroll position asked for, until the content's scrolled there or it's given up on; one held stays asked for as
   * what's above it loads and grows, which would otherwise carry what's shown away, until it's given up on or something
   * else moves the content
   */
  let wanted: { top: number, until: number, isHeld: boolean } | undefined
  const reach = () => {
    if (wanted && performance.now() > wanted.until)
      wanted = undefined
    if (!wanted)
      return
    body.scrollTop = wanted.top + shift
    // A fraction of a px short is there
    if (!wanted.isHeld && scrolled() > wanted.top - 1)
      wanted = undefined
  }
  /** Scrolls the content to a position, now if it's long enough, else as it grows, and held there if asked */
  const scrollTo = (top: number, { isHeld = false } = {}) => {
    wanted = { top, until: performance.now() + REACH_MS, isHeld }
    reach()
  }
  /**
   * px the content is scrolled down, or is to be while a position asked for is still to be reached, so a page left
   * before it's long enough to be where it was is kept as there, not as wherever it had got to
   */
  const scrolledOrAsked = () =>
    wanted && performance.now() <= wanted.until ? wanted.top : scrolled()

  /** A scroll flung by a drag the sheet owned, carrying on by itself as a phone's own lists do, slowing until it stops */
  let flinging = 0
  const fling = (velocity: number) => {
    let speed = velocity
    let top = body.scrollTop
    let last = performance.now()
    const step = (now: number) => {
      const elapsed = now - last
      last = now
      top += speed * elapsed
      speed *= DECAY ** elapsed
      body.scrollTop = top
      if (Math.abs(speed) > STOPPED && top > 0 && top < maxScroll())
        flinging = requestAnimationFrame(step)
    }
    flinging = requestAnimationFrame(step)
  }
  // Anything else moving the content takes over from a scroll asked for or flung
  for (const type of ["pointerdown", "wheel", "keydown"])
    panel.addEventListener(type, () => {
      wanted = undefined
      cancelAnimationFrame(flinging)
    }, { passive: true })

  watch([detent], () => {
    panel.classList.toggle("lowered", detent.value === "lowered")
    grabber.setAttribute("aria-label", detent.value === "lowered" ? "Raise the panel" : "Lower the panel")
    // Lowered, the keyboard goes too, as what it was typing in is put away
    if (detent.value === "lowered")
      typedIn()?.blur()
    move()
  })
  // The room it has changing sets it at its detent again, and what it shows changing size is scrolled on to where
  // that was asked to be. The sheet's own slides resize it too, and rest after them anyway
  const resized = new ResizeObserver(() => {
    if (!drag && !panel.classList.contains("moving"))
      rest()
    reach()
  })
  for (const element of [app, panel, header, content])
    resized.observe(element)

  // Anything taking focus in the sheet, like a field, needs it up, but the grabber, which Chrome focuses as it's tapped,
  // right after the tap has lowered the sheet
  panel.addEventListener("focusin", ({ target }) => {
    if (target !== grabber)
      raise()
  })
  /**
   * When the browser's own scroll last moved the content, from a touch left to it on through its coasting after, or
   * nothing once the sheet has moved it since. iOS goes on reporting where that scroll was for a while after another
   * touch stops it, so a drag moving the content then would be thrown back and forth by the two
   */
  let coasted: number | undefined
  const isCoasting = () => coasted !== undefined && body.scrollTop > 0 && performance.now() - coasted < COAST_MS
  body.addEventListener("scroll", () => {
    // The header blurs the body once it has scrolled beneath it
    panel.classList.toggle("scrolled", body.scrollTop > 0)
    if (coasted !== undefined)
      coasted = performance.now()
  }, { passive: true })

  // Dragged to any height between lowered and tall, and on into scrolling the body, by the grabber or the header, or
  // by the content when its first move makes the touch the sheet's. Tapping the grabber or the header toggles it,
  // and taps on anything else are left alone. A touch only becomes a drag once it's moved, so a tap changes nothing
  // about the sheet, and a field tapped opens its keyboard or picker where it is. Where a touch starts says what a
  // drag from there moves: from the handle, the grabber or the header, the sheet alone; from the home's search, its
  // buttons too, the sheet alone as well, though a tap there is the search's; from the rest of the content, the sheet
  // and on into scrolling
  let touched: {
    x: number, y: number, at: number, from: "handle" | "search" | "content",
    canGoBack: boolean, isCoasting: boolean, owner?: Owner
  } | undefined
  /**
   * A drag in hand: the finger's last y and when, how fast its travel is changing, and the sheet as the drag found
   * it, laid out in a box as tall as tall, with its travel from there and its furthest (travelOf in detents.mts)
   */
  let drag: {
    y: number, at: number, velocity: number, travel: number, visible: number,
    box: number, base: number, most: number, maxScroll: number, lowered: number, half: number, tall: number
  } | undefined

  /** Shows the sheet and its content at a travel, kept within the drag's, and says where that was kept */
  const show = (travel: number) => {
    const held = drag!
    held.travel = Math.min(held.most, Math.max(held.lowered, travel))
    const { extent, scrollTop } = placed(held, held.travel, held.base, held.maxScroll)
    set("--sheet-drop", held.box - extent)
    // The content shows no further down than its end, scrolled no further than fills what shows of the body, and the
    // box being taller than that shows, the browser may hold it short of there, which the shift makes up
    const visible = Math.min(scrollTop, Math.max(0, body.scrollHeight - keyboard - (extent - body.offsetTop)))
    if (visible !== held.visible)
      body.scrollTop = held.visible = visible
    shiftTo(body.scrollTop - visible)
    return held.travel
  }

  /**
   * Takes the sheet up from where it is, laid out to move anywhere between lowered and tall and, by its content, to
   * scroll on past it; alone, as by its handle, it goes no further than tall, and leaves the content scrolled as it is
   */
  const grab = (y: number, at: number, isAlone: boolean) => {
    const { half, tall } = caps()
    const extent = extentNow()
    const scrolled = body.scrollTop - translated(content)
    coasted = undefined
    panel.classList.remove("moving")
    // A mouse dragging by the content would select text along the way
    panel.classList.add("dragging")
    getSelection()?.removeAllRanges()
    set("--sheet-max", Math.max(half, tall))
    const height = box()
    const lowered = loweredExtent()
    const most = maxScroll()
    // At tall to the fraction of a px that a rect can be off by is at tall
    const { from, base, most: furthest } =
      isAlone ? { from: extent, base: scrolled, most: height } : travelOf({ lowered, tall: height }, extent >= height - 1 ? height : extent, scrolled, most)
    drag = { y, at, velocity: 0, travel: from, visible: NaN, box: height, base, most: furthest, maxScroll: most, lowered, half, tall: height }
    show(from)
    return drag
  }

  /**
   * A page being swiped back: the finger's last x and when, how fast, the page's element and how far it's across,
   * and how wide the sheet is, which is all the way back
   */
  let swipe: { x: number, at: number, velocity: number, dx: number, view: HTMLElement, width: number } | undefined

  /** Shows the page this far across, following the finger and never left of where it rests */
  const slide = (dx: number) => {
    const held = swipe!
    held.dx = Math.max(0, dx)
    held.view.style.translate = `${px(held.dx)} 0`
  }

  /** Lets the page go: off the sheet and Back, or back to where it rests, each a short slide */
  const letGo = (goesBack: boolean) => {
    const { view, width } = swipe!
    swipe = undefined
    panel.classList.remove("swiping")
    panel.classList.add("settling")
    view.style.translate = goesBack ? `${px(width)} 0` : ""
    Promise.all(view.getAnimations().map(animation => animation.finished)).then(() => {
      panel.classList.remove("settling")
      view.style.translate = ""
      if (goesBack)
        pages.back()
    }, () => {})
  }

  /**
   * Whose a touch on the content is, which its first move decides for good: the sheet's, the page's to swipe back,
   * or else the content's own, which the browser scrolls as it would anything
   */
  const claim = (x: number, y: number) => {
    if (!touched || touched.owner)
      return
    const dx = x - touched.x
    const dy = y - touched.y
    if (dx === 0 && dy === 0)
      return
    const isTall = extentNow() >= caps().tall - 1
    const canScroll = touched.from === "content" && body.scrollTop < maxScroll() - 1
    const whose = owner({ isTall, canScroll, canGoBack: touched.canGoBack, dx, dy })
    // A pull down on content still coasting is the browser's too, as any list's is, till it has settled or is at its top.
    // Only at tall, where alone the browser scrolls it: below, a touch just left to the content for a sideways move
    // would otherwise give the next pull to the browser as well, scrolling what the sheet should move with
    if (whose === "content" || whose === "sheet" && isTall && touched.isCoasting) {
      touched = undefined
      coasted = performance.now()
    }
    else
      touched.owner = whose
  }

  /** Whether an element, or one it's in up to the panel, scrolls sideways itself, as a row of chips does */
  const inScroller = (target: Element | null): boolean =>
    target !== null && target !== panel && (
      target.scrollWidth > target.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(target).overflowX) || inScroller(target.parentElement)
    )

  panel.addEventListener("pointerdown", event => {
    // Another finger mid-drag changes nothing
    if (drag)
      return
    const target = event.target as Element
    touched = undefined
    // A question asked keeps the pointer, as does a field of many lines being typed in, which scrolls, and any field
    // from a mouse, which opens it as it's pressed. A finger only opens a field with a tap, so a drag up or down from
    // one is the sheet's, as from anything else, the keyboard up or not, while one across it is the field's, for its
    // cursor. Links and buttons in the header, which is otherwise a handle, keep theirs too
    const field = target.closest("input, textarea, select")
    if (!isSheet() || target.closest("dialog") || field && (event.pointerType === "mouse" || field === document.activeElement && field.matches("textarea")))
      return
    const isHandle = target.closest(".grabber, .panel-header") !== null && !target.closest("a, button:not(.grabber)")
    const from = isHandle ? "handle" : target.closest(".search-row") ? "search" : "content"
    const canGoBack = from === "content" && !field && !swipe && canSwipeBack({ hasPage: pages.hasPage(), x: event.clientX, inScroller: inScroller(target) })
    touched = {
      x: event.clientX, y: event.clientY, at: event.timeStamp, from,
      canGoBack, isCoasting: from === "content" && isCoasting(), owner: isHandle ? "sheet" : undefined
    }
    // A handle holds the pointer from the start, so a drag up off the sheet still moves it; anything else only once
    // it's a drag, as a click goes to whatever holds the pointer when it's let go
    if (isHandle)
      panel.setPointerCapture(event.pointerId)
  })

  // The browser would scroll the content for a touch pulling it, and take the touch from the sheet to do so, so
  // one that's the sheet's is kept from it. Its first move, before pointermove has heard of it, may be the one
  // that claims it
  panel.addEventListener("touchmove", event => {
    const { clientX, clientY } = event.changedTouches[0]
    claim(clientX, clientY)
    if (drag || swipe || touched?.owner)
      event.preventDefault()
  }, { passive: false })

  panel.addEventListener("pointermove", event => {
    claim(event.clientX, event.clientY)
    if (!touched)
      return
    if (touched.owner === "back") {
      if (!swipe) {
        const view = body.querySelector<HTMLElement>(".view")
        if (event.clientX - touched.x < SLOP || !view)
          return
        panel.setPointerCapture(event.pointerId)
        panel.classList.add("swiping")
        // From where and when it was touched, as a drag's first move is
        swipe = { x: touched.x, at: touched.at, velocity: 0, dx: 0, view, width: panel.clientWidth }
      }
      const held = swipe
      const was = held.dx
      slide(held.dx + event.clientX - held.x)
      held.velocity = (held.dx - was) / Math.max(1, event.timeStamp - held.at)
      held.x = event.clientX
      held.at = event.timeStamp
      return
    }
    if (!drag) {
      if (Math.abs(event.clientY - touched.y) < SLOP)
        return
      panel.setPointerCapture(event.pointerId)
    }
    // From where and when it was touched, so the first move's speed is over the time since, not an instant
    const held = drag ?? grab(touched.y, touched.at, touched.from !== "content")
    const was = held.travel
    const travel = show(was + held.y - event.clientY)
    held.velocity = (travel - was) / Math.max(1, event.timeStamp - held.at)
    held.y = event.clientY
    held.at = event.timeStamp
  })

  const release = (event: PointerEvent) => {
    const wasTouched = touched
    touched = undefined
    if (swipe) {
      const { width, dx, velocity, at } = swipe
      letGo(event.type !== "pointercancel" && swipesBack(width, dx, releaseVelocity(velocity, event.timeStamp - at)))
      return
    }
    if (!drag) {
      // A tap on the grabber or the header toggles it
      if (wasTouched?.from === "handle" && event.type === "pointerup")
        toggle()
      return
    }
    const { travel, at, lowered, half, tall } = drag
    const velocity = releaseVelocity(drag.velocity, event.timeStamp - at)
    drag = undefined
    panel.classList.remove("dragging")

    const current = detent.peek()
    // Let go in the body's scroll, the sheet is tall and the scroll carries on; else it lands among the detents
    const isScrolled = travel > tall
    const next = event.type === "pointercancel" ? current : isScrolled ? "tall" : landing({ lowered, half, tall }, travel, velocity)
    if (isScrolled && event.type !== "pointercancel")
      fling(velocity)
    // A new detent slides there when it's watched, so only staying put needs the slide back
    if (next === current)
      move()
    else
      detent.value = next
  }
  panel.addEventListener("pointerup", release)
  panel.addEventListener("pointercancel", release)

  // Pointers toggle it on release, so a click only toggles from the keyboard
  grabber.addEventListener("click", event => {
    if (event.detail === 0)
      toggle()
  })

  // The page never scrolls, but iOS scrolls it anyway to show a field the keyboard would cover, and can leave it
  // scrolled once the keyboard's gone, drawing everything fixed away from where its taps land. The sheet lifts the
  // field above the keyboard itself, so the page goes straight back
  addEventListener("scroll", () => {
    // Unless zoomed in, where panning about is what scrolls it
    if ((scrollX || scrollY) && (window.visualViewport?.scale ?? 1) <= 1)
      window.scrollTo(0, 0)
  }, { passive: true })

  // The sheet's floor is the bottom of the visual viewport, which the keyboard is all that keeps short of the app's,
  // so whatever it covers is the keyboard, focus or no focus, and nothing's left to say it's up once it's gone. It's
  // measured from the app, which fills the layout viewport, never innerHeight, which iOS reports as the visual
  // viewport's height while it scrolls the page to show a field the keyboard would cover, as if there were no keyboard
  const viewport = window.visualViewport
  if (viewport) {
    const lift = () => {
      // Zoomed in, the visual viewport is short of the app by the zoom, which the sheet doesn't chase
      const covered = viewport.scale > 1 ? 0 : Math.max(0, app.getBoundingClientRect().bottom - viewport.offsetTop - viewport.height)
      const isNew = covered !== keyboard
      keyboard = covered
      set("--keyboard", keyboard)
      // On the root too, for what's over the sheet rather than in it, as Remind me's dialog (src/reminders/ui/Sheet.tsx)
      document.documentElement.style.setProperty("--keyboard-inset", px(keyboard))
      settle()
      // The field typed in, in sight above the keyboard once the sheet's at rest there, now or after its slide
      if (isNew && covered)
        reveal = typedIn()
      if (!panel.classList.contains("moving"))
        revealField()
    }
    // Once per frame, as the viewport reports every step of the keyboard or toolbar animating
    let lifting = 0
    const liftLater = () => {
      cancelAnimationFrame(lifting)
      lifting = requestAnimationFrame(lift)
    }
    viewport.addEventListener("resize", liftLater)
    viewport.addEventListener("scroll", liftLater)
  }

  return { scrolled: scrolledOrAsked, scrollTo }
}

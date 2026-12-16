/** @jsxImportSource bruh/browser */

// A building's profile on its place's page (Pages.tsx), from the profiles the build makes of the judged records
// (src/places/profiles.mts): under Directions, its photos as a strip that opens a viewer over everything, crediting
// and licensing each as its license asks, then its verdict, rating and scores; below what's on there, what it is and
// its facts, each citing its sources; and at the page's foot, who took the photos. Photos are the licensors' own,
// served through the Worker at a width (worker/photos.mts) and kept by the browser's own cache, never the service
// worker's, so offline a tile not seen before says what it shows instead

import { r } from "bruh/reactive"
import { type Photo, type PhotoWidth, type Profile, DIMENSIONS, photoSrc, rankText } from "../../places/profiles.mts"

/**
 * A photo at a width, or where it can't load, as offline, what it shows, which then names it as the photo's own text
 * did
 */
const Shot = ({ photo, width, eager = false }: { photo: Photo, width: PhotoWidth, eager?: boolean }) => {
  const alt: HTMLElement = <span class="shot-alt" aria-hidden="true">{photo.caption}</span>
  const img: HTMLImageElement =
    <img src={photoSrc(photo.url, width)} alt={photo.caption} loading={eager ? "eager" : "lazy"} decoding="async" onerror={() => {
      img.hidden = true
      alt.removeAttribute("aria-hidden")
    }} />
  return <>{img}{alt}</>
}

/** Who took a photo and its license, each linking to its page, as the license asks */
const Credit = ({ photo }: { photo: Photo }) =>
  <>
    <a href={photo.page} target="_blank" rel="noopener">{photo.credit}</a>
    {", "}
    {photo.licenseUrl ? <a href={photo.licenseUrl} target="_blank" rel="noopener">{photo.license}</a> : photo.license}
  </>

/**
 * The photos as a strip, each opening a viewer over the whole screen at it, which swipes through them all, or steps
 * by the arrow keys, each with its caption, credit and license, till Close, Escape, or Back. The viewer's photos are
 * asked for once it first opens, as WebKit loads even a lazy image in a closed dialog
 */
export const Photos = ({ name, photos }: { name: string, photos: readonly Photo[] }) => {
  const isOpened = r(false)
  const slides = photos.map(photo =>
    <li>
      <figure>
        <div class="shot">{() => isOpened.value && <Shot photo={photo} width={1280} />}</div>
        <figcaption>
          {photo.caption}{photo.year !== undefined && `, ${photo.year}`}
          <small><Credit photo={photo} /></small>
        </figcaption>
      </figure>
    </li> as HTMLLIElement
  )
  const strip: HTMLUListElement = <ul>{slides}</ul>
  /** A step through the photos by the arrow keys, a slide either way */
  const step = (event: KeyboardEvent) => {
    const by = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0
    if (!by)
      return
    event.preventDefault()
    strip.scrollBy({ left: by * strip.clientWidth, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" })
  }
  // Close comes first, so it's what the dialog focuses as it opens, rather than a credit's link in the first slide
  const viewer: HTMLDialogElement =
    <dialog class="viewer" aria-label={`Photos of ${name}`} onkeydown={step}>
      <button type="button" class="viewer-close" aria-label="Close" onclick={() => viewer.close()}><span class="icon icon-close" /></button>
      {strip}
    </dialog>
  // Open, the viewer is an entry in the history of its own, at the building's link, so Back closes it and stays on
  // the building, and closed otherwise, it's taken back out. Its entry is this opening's alone, as one left in the
  // history by a reload isn't the viewer open now
  let opened: { id: string, following: AbortController } | undefined
  viewer.addEventListener("close", () => {
    const isOwn = opened !== undefined && Object(history.state).viewer === opened.id
    opened?.following.abort()
    opened = undefined
    if (isOwn)
      history.back()
  })
  const open = (i: number) => {
    isOpened.value = true
    viewer.showModal()
    opened = { id: crypto.randomUUID(), following: new AbortController() }
    history.pushState({ ...Object(history.state), viewer: opened.id }, "")
    addEventListener("popstate", () => viewer.close(), { signal: opened.following.signal })
    // Scrolled a frame later, as WebKit snaps a scroller just shown back to its start
    requestAnimationFrame(() => strip.scrollLeft = slides[i].offsetLeft)
  }
  return (
    <>
      <div class="sideways photo-strip"><ul aria-label="Photos">
        {photos.map((photo, i) =>
          <li><button type="button" class="shot" onclick={() => open(i)}><Shot photo={photo} width={500} eager={i === 0} /></button></li>
        )}
      </ul></div>
      {viewer}
    </>
  )
}

/** Who took the photos, each named once, linking to their first photo's page, as a page's foot says */
export const PhotoCredits = ({ photos }: { photos: readonly Photo[] }) =>
  <p class="view-foot muted credits">
    Photos: {photos
      .filter(({ credit }, i) => photos.findIndex(photo => photo.credit === credit) === i)
      .map(({ credit, page }, i) => <>{i > 0 && ", "}<a href={page} target="_blank" rel="noopener">{credit}</a></>)}
  </p>

/**
 * The verdict, then the rating in a line, its overall of ten and rank, over the six scores it's the weighted mean of.
 * Numbers as text, not Intl elements, which fill in a tick later and would reflow the page under a scroll restored
 */
export const Rating = ({ profile, ranked }: { profile: Profile, ranked: number }) =>
  <>
    {profile.verdict && <p class="verdict">{profile.verdict}</p>}
    {profile.rating && <>
      <p class="rating"><strong>{profile.rating.overall}</strong> of 10 · {rankText(profile, ranked)}</p>
      <dl class="scores">{DIMENSIONS.map(dimension => <div><dt>{dimension}</dt><dd>{profile.rating![dimension]}</dd></div>)}</dl>
    </>}
  </>

/**
 * What a building is for, its style and who designed it, a line each, and its facts, each followed by the sources it
 * cites, by their publishers, each named by its title as well, as one publisher may be cited for two articles
 */
export const About = ({ profile }: { profile: Profile }) => {
  const what = [profile.use, profile.style, profile.architect && `Designed by ${profile.architect}`].filter(Boolean)
  return (what.length > 0 || profile.facts.length > 0) &&
    <>
      <h2 class="eyebrow">About</h2>
      {what.map(line => <p class="view-facts">{line}</p>)}
      {profile.facts.length > 0 &&
        <ul class="facts">
          {profile.facts.map(({ text, src }) =>
            <li>
              {text}
              {src.map((id, i) => {
                const source = profile.sources[id]
                return <>{i ? ", " : " "}<a class="cite" href={source.url} target="_blank" rel="noopener" title={source.title} aria-label={source.publisher && `${source.publisher}: ${source.title}`}>{source.publisher ?? source.title}</a></>
              })}
            </li>
          )}
        </ul>}
    </>
}

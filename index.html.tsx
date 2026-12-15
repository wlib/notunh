/** @jsxImportSource bruh/server */
import { MetaDocument } from "bruh/server"
import { Head } from "./src/shell/Head.tsx"
import { REPO } from "./src/shell/pages.mts"
// Backward, so address harvesters reading the page or this source skip it; page.tsx turns it into a link
const EMAIL_BACKWARD = "ppa.hnuton@leinad"

// The map is the app, so this device's way in once it has had it open, by the trip the map keeps for the day whether or
// not one's planned (src/map/state/trip.mts): reached from anywhere but another of the site's pages, as typed, from the
// home screen or from a search, this page goes on to it before it's drawn. In place of itself, so Back from the map
// passes it by, and only from here, so a first visit, a crawler and a link from the site always see this page. Back to
// it is from the site too, though a page come back to keeps the referrer it was first opened with
const RETURNING = `try { if (location.pathname === "/" && localStorage.getItem("map-trip") !== null && !document.referrer.startsWith(location.origin + "/") && performance.getEntriesByType("navigation")[0]?.type !== "back_forward") location.replace("/map/") } catch {}`

// Offline, the service worker answers a page it hasn't kept with this one (src/sw/worker.mts), at that page's address,
// so here it says the page asked for can't open yet, and opens it once the device is back online
const ELSEWHERE = `if (location.pathname !== "/") { document.currentScript.previousElementSibling.hidden = false; addEventListener("online", () => location.reload()) }`

export default () =>
  new MetaDocument(
    <html lang="en-US">
      <Head path="/" script="/src/shell/page.tsx" />
      <body>
        <script>{RETURNING}</script>
        <main class="page">
          <header class="intro">
            <h1 class="wordmark"><span>not</span>unh</h1>
            <p>An unofficial guide to UNH, on one map.</p>
          </header>

          <p class="elsewhere" role="status" hidden>
            That page isn't kept on this device yet, so it can't open with no signal. It will once you're back online.
          </p>
          <script>{ELSEWHERE}</script>

          {/* The one way in: the map itself over a poster that says so. The picture is a capture of the map on a
              weekday afternoon, pinned, and the same in either theme, as the map itself is; at 1000 px wide for the
              column at its widest on a phone's or a laptop's screen, and 600 for a screen that needs no more */}
          <a class="way-in" href="/map/">
            <img src="/home/map-1000.webp" srcset="/home/map-600.webp 600w, /home/map-1000.webp 1000w" sizes="(min-width: 34rem) 31.5rem, calc(100vw - 2.5rem)" width="1000" height="750" alt="The middle of the UNH campus from above, tilted, with Wildcat Transit's buses on Main Street and the day's events marked on its buildings" fetchpriority="high" />
            <span class="poster">
              <span class="poster-label">Buses · events · classes · dining · laundry · parking</span>
              <strong>Open the map</strong>
              <span>Every bus live, what's on today, what's for lunch, and a free washer.</span>
              <span class="way-in-go" aria-hidden="true"><span class="icon icon-forward" /></span>
            </span>
          </a>

          <p class="muted straight">
            Or straight to <a href="/dining/">dining menus</a>, <a href="/laundry/">laundry</a>, or{" "}
            <a href="/map/buses">the buses</a>. Keep it handy: add notunh to your home screen.
          </p>
          {/* How, in the browser it's open in (src/shell/install.tsx) */}
          <div data-install />

          <section>
            <h2>Made for UNH students</h2>
            <p>
              by Daniel Ethridge. Independent of UNH, free to use, and <a href={REPO}>open source</a>.
            </p>
            <p>
              Have a suggestion or spotted a problem? <a data-email-backward={EMAIL_BACKWARD}>Email Daniel</a> or
              report it on <a href={`${REPO}/issues`}>GitHub</a>.
            </p>
          </section>

          <details id="usage">
            <summary>Usage stats</summary>
            <p>notunh records basic info like page views and errors for everyone.</p>
            <p>If you opt in, notunh also collects stats without identifying you, like:</p>
            <ul>
              <li>which features people use and how</li>
              <li>which bus stops and buildings are popular</li>
            </ul>
            <p>
              It never collects your exact location or what you type. Stats are kept in{" "}
              <a href="https://posthog.com">PostHog</a> and aren't shared with anyone else or used for ads.
            </p>
            <label class="choice">
              <input type="checkbox" data-usage />
              Share usage stats
            </label>
            <p class="muted" data-usage-private hidden>
              Your browser has Global Privacy Control on, so only page views and errors are counted.
            </p>
          </details>

          <details>
            <summary>Data sources &amp; credits</summary>
            <dl class="credits">
              <dt>Live buses</dt>
              <dd><a href="https://umoiq.com">Umo IQ</a>, which tracks Wildcat Transit's buses</dd>
              <dt>Bus schedules</dt>
              <dd><a href="https://www.unh.edu/transportation">Wildcat Transit</a></dd>
              <dt>Walking directions and places</dt>
              <dd>The streets, paths, and buildings of <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a></dd>
              <dt>Place search</dt>
              <dd><a href="https://photon.komoot.io">Photon</a>, by Komoot</dd>
              <dt>Map</dt>
              <dd>
                <a href="https://maplibre.org">MapLibre</a>, with tiles from <a href="https://openfreemap.org">OpenFreeMap</a>,{" "}
                <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>
              </dd>
              <dt>Events</dt>
              <dd>
                <a href="https://unh.presence.io">Wildcat Link</a>, the <a href="https://www.unh.edu/calendar">UNH Events Calendar</a>,{" "}
                <a href="https://unhwildcats.com">UNH Athletics</a>, and <a href="https://unh.dserec.com/online/clubsports">Club Sports</a>
              </dd>
              <dt>Classes</dt>
              <dd>
                UNH's <a href="https://courses.unh.edu">Course Search</a> and academic calendar; prerequisites and programs from{" "}
                the <a href="https://catalog.unh.edu">UNH Catalog</a>
              </dd>
              <dt>Parking</dt>
              <dd>
                <a href="https://www.unh.edu/transportation/parking">UNH Transportation</a>,{" "}
                <a href="https://parkmobile.io">ParkMobile</a> zones, and lots from{" "}
                <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>
              </dd>
              <dt>Fraternities and sororities</dt>
              <dd>
                UNH's <a href="https://students.unh.edu/get-involved/fraternity-sorority-life/chapter-scorecards">chapter scorecards</a>{" "}
                and <a href="https://unh.presence.io">Wildcat Link</a>, the chapters' own sites, and houses from the Town of{" "}
                Durham's <a href="https://experience.arcgis.com/experience/a6fe1e98132c482fbff560ffedc7f14d">parcel map</a> and{" "}
                <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>
              </dd>
              <dt>Menus</dt>
              <dd>UNH Dining, through <a href="https://unh.nutrislice.com">Nutrislice</a></dd>
              <dt>Laundry</dt>
              <dd>The machines' own status, from <a href="https://laundryconnectlive.com">LaundryConnect</a> by Automatic Laundry</dd>
            </dl>
            <p class="muted">
              Everything is checked nightly. Built with <a href="https://github.com/Technical-Source/bruh">bruh</a> and <a href="https://vite.dev">Vite</a>,
              and hosted on <a href="https://workers.cloudflare.com">Cloudflare</a>.
            </p>
          </details>
        </main>
      </body>
    </html>
  ).toStringPromise()

/** @jsxImportSource bruh/browser */

// Adding notunh to the Home Screen, where it isn't there already: the steps in this browser (install.mts), or, where
// the browser offers to do it itself, as Chrome does, its own button

import { r } from "bruh/reactive"
import { Icon } from "./ui.tsx"
import { guideFor } from "./install.mts"

/** Chrome's offer to install the page, which TypeScript's DOM lacks as no other engine has it */
type InstallPrompt = Event & { prompt: () => Promise<{ outcome: "accepted" | "dismissed" }> }

const isInstalled = r(matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true)
const offer = r<InstallPrompt>()
// Held for the button, rather than Chrome's own banner over the map
addEventListener("beforeinstallprompt", event => {
  event.preventDefault()
  offer.value = event as InstallPrompt
})
addEventListener("appinstalled", () => isInstalled.value = true)

const guide = guideFor(navigator.userAgent, navigator.maxTouchPoints)

/** The steps in this browser, none where they aren't known, and any step that comes after them */
export const InstallSteps = ({ then }: { then?: string }) =>
  <ol class="install-steps">
    {guide?.steps.map(({ icon, text }) => <li><span class="install-mark"><Icon name={icon} /></span>{text}</li>)}
    {then && <li><span class="install-mark"><Icon name="check" /></span>{then}</li>}
  </ol>

/** The way to add notunh, folded, while it's not added and this browser can */
export const Install = () =>
  () => !isInstalled.value && (guide || offer.value) &&
    <details class="install">
      <summary>{guide?.title ?? "Install notunh"}</summary>
      {() => offer.value
        // An offer is good for one asking
        ? <button type="button" class="button primary" onclick={() => { void offer.peek()!.prompt(); offer.value = undefined }}>Install</button>
        : <InstallSteps />}
    </details>

// How to add notunh to a Home Screen, or a desktop's Dock or apps, in the browser it's open in: the steps, each with
// what to tap as that browser draws it (base.css's icons). Told by the browser's own name for itself, as nothing else
// says where its menus are; one that isn't known, or can't add it, has no steps rather than wrong ones

/** What to tap, as an icon of base.css, and what to do in words */
export type Step = { icon: string, text: string }

/** What adding it is called here, and its steps in order */
export type Guide = { title: string, steps: Step[] }

/** An app that opens links in a browser of its own, which can't add to a Home Screen */
const IN_APP = /Instagram|FBA[NV]|Snapchat|TikTok|musical_ly|BytedanceWebview|LinkedInApp/

const HOME = "Add notunh to your Home Screen"
const ADD: Step = { icon: "add-box", text: "Tap Add to Home Screen, then Add" }
const VIEW_MORE: Step = { icon: "expand", text: "Tap View More, or scroll down" }

/** The steps on an iPhone or iPad, whose every browser adds it from the system's share sheet */
const ios = (agent: string): Step[] => {
  const version = Number(agent.match(/Version\/(\d+)/)?.[1] ?? 0)
  const share: Step[] =
    /CriOS/.test(agent)         ? [{ icon: "share", text: "Tap Share in the address bar" }] :
    /FxiOS|EdgiOS/.test(agent)  ? [{ icon: "lines", text: "Open the browser's menu" }, { icon: "share", text: "Tap Share" }] :
    // Safari on an iPhone moved Share into a menu in iOS 26, and that menu into the address bar in iOS 27
    !/iPhone|iPod/.test(agent)  ? [{ icon: "share", text: "Tap Share beside the address" }] :
    version >= 27               ? [{ icon: "lines", text: "Tap the menu in the address bar" }, { icon: "share", text: "Tap Share" }] :
    version === 26              ? [{ icon: "dots",  text: "Tap ••• beside the address" }, { icon: "share", text: "Tap Share" }] :
                                  [{ icon: "share", text: "Tap Share, under the page" }]
  return [...share, VIEW_MORE, ADD]
}

const android = (agent: string): Step[] =>
  /SamsungBrowser/.test(agent) ? [{ icon: "lines", text: "Open the browser's menu" }, { icon: "add-box", text: "Tap Add page to, then Home screen" }] :
  /Firefox/.test(agent)        ? [{ icon: "dots-down", text: "Open the browser's menu" }, { icon: "add-box", text: "Tap Add to Home screen" }] :
                                 [{ icon: "dots-down", text: "Open the browser's menu" }, { icon: "add-box", text: "Tap Add to Home screen, then Install" }]

/** How to add notunh in a browser, by its user agent and how many fingers its screen takes, or nothing where it can't be */
export const guideFor = (agent: string, touchPoints: number): Guide | undefined => {
  // An iPad calls itself a Mac, but no Mac has a touchscreen
  const isIos = /iPhone|iPad|iPod/.test(agent) || /Macintosh/.test(agent) && touchPoints > 1
  if (IN_APP.test(agent))
    return { title: HOME, steps: [
      { icon: "dots",    text: "Open this app's menu" },
      { icon: "browser", text: `Tap Open in ${isIos ? "Safari" : "Chrome"}, or in your browser` },
      { icon: "add-box", text: "Add notunh from there" }
    ] }
  if (isIos)
    return { title: HOME, steps: ios(agent) }
  if (/Android/.test(agent))
    return { title: HOME, steps: android(agent) }
  if (/Edg\//.test(agent))
    return { title: "Install notunh", steps: [{ icon: "dots", text: "Open the browser's menu" }, { icon: "install", text: "Choose More tools, then Apps, then Install notunh" }] }
  if (/Chrome\//.test(agent))
    return { title: "Install notunh", steps: [{ icon: "install", text: "Click Install, at the end of the address bar" }] }
  // Safari on a Mac adds to the Dock from 17
  if (/Macintosh/.test(agent) && Number(agent.match(/Version\/(\d+).*Safari/)?.[1] ?? 0) >= 17)
    return { title: "Add notunh to your Dock", steps: [{ icon: "share", text: "Click Share in the toolbar" }, { icon: "add-box", text: "Choose Add to Dock" }] }
}

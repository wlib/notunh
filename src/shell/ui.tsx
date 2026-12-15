/** @jsxImportSource #jsx */

// Rendered on either side: #jsx is bruh's browser JSX in a page's code and its server JSX where pages are rendered at
// build time (package.json imports), so a page's shell and its app share these

/**
 * The app's name leading home, then the page's own, the page's heading unless what it shows has one of its own, as an
 * event's page has its title
 */
export const AppTitle = ({ page, isHeading = true }: { page: string, isHeading?: boolean }) => {
  const Tag = isHeading ? "h1" : "p"
  return (
    <Tag class="app-title">
      <a href="/">notunh</a>
      <span aria-hidden="true">/</span>
      {page}
    </Tag>
  )
}

/** The map's heading, for screen readers and search engines alone, as the sheet opens on its search */
export const MapTitle = () =>
  <h1 class="app-title visually-hidden">notunh map</h1>

/** An icon from base.css, like "close" */
export const Icon = ({ name }: { name: string }) =>
  <span class={`icon icon-${name}`} aria-hidden="true" />

/**
 * The head of a page of its own, like dining's: the way back to where the sheet has it, then the app's title. A visit
 * that came from the map goes back to it as it was left (index.mts); any other follows the link
 */
export const PageHead = ({ page, sheet }: { page: string, sheet: string }) =>
  <header class="page-head">
    <a class="back" href={sheet} data-back><span aria-hidden="true">‹</span> Map</a>
    <AppTitle page={page} />
  </header>

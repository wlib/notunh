/// <reference types="vitest/config" />
import { resolve } from "node:path"
import { build, defineConfig, type Connect, type Rolldown } from "vite"
import bruh from "vite-plugin-bruh"
import browserslist from "browserslist"
import esbuildTargets from "browserslist-to-esbuild"
import { browserslistToTargets } from "lightningcss"
import { binaryModule } from "./tests/worker/hooks.mts"

// The browsers in package.json, so JS and CSS are lowered only as far as the oldest of them needs
const browsers = browserslist()

const packageOf = (id: string) =>
  id.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1]

/**
 * Each package the app imports in a chunk of its own, along with what it imports in turn,
 * so changing the app doesn't make anyone download maplibre again
 */
const packageChunk = (id: string, chunking: Rolldown.ChunkingContext) => {
  const seen = new Set([id])
  let module = id
  while (true) {
    const importer = chunking.getModuleInfo(module)?.importers[0]
    if (!importer || !packageOf(importer) || seen.has(importer))
      return packageOf(module)?.replace("@", "").replace("/", "-")
    seen.add(module = importer)
  }
}

/**
 * Packages only an engine without a global needs (src/shared/temporal.mts), by the global: named in a page's head as a
 * polyfill for it, which no browser fetches for being named, and which the service worker keeps only where the
 * global is missing (src/shell/manifest.mts)
 */
const POLYFILLS: Record<string, string> = { "temporal-polyfill": "Temporal" }

// Where the pages are built, for the service worker to be built beside them
let outDir = "dist"

// A laundry room's own path, like /laundry/adams-tower/, which the Worker answers with the laundry page, a pin's, like
// /p/abc123, which it answers with the pin page, and one of the map's pages, like /map/place/Kingsbury+Hall, which it
// answers with the map
const ROOM = /^\/laundry\/[\w-]+\/$/
const PIN = /^\/p\/[\w-]+$/
const MAP_PAGE = /^\/map\/[^/]/

/**
 * Each laundry room as the laundry page, each pin as the pin page, and each of the map's pages as the map. The browser
 * keeps the real URL, so the page still reads its path and query
 */
const toPage: Connect.NextHandleFunction = (request, _, next) => {
  const path = request.url?.split("?")[0]
  if (path && ROOM.test(path))
    request.url = "/laundry/"
  else if (path && PIN.test(path))
    request.url = "/p/"
  else if (path && MAP_PAGE.test(path))
    request.url = "/map/"
  next()
}

export default defineConfig({
  plugins: [
    {
      // The Worker's WebAssembly and fonts, for its tests, as wrangler bundles them (tests/worker/hooks.mts)
      name: "worker-binaries",
      apply: (_, { mode }) => mode === "test",
      enforce: "pre",
      load: id => binaryModule(id)
    },
    {
      // As the Worker does, so rooms, pins and the map's pages open by their paths in development and preview too
      name: "page-paths",
      // Before bruh's, which renders pages by their paths
      enforce: "pre",
      configureServer: server => void server.middlewares.use(toPage),
      configurePreviewServer: server => void server.middlewares.use(toPage)
    },
    {
      // A page names everything the service worker keeps for it in its head (src/shell/manifest.mts), but Vite's head
      // names only the code a page starts with. Code it imports later, like PostHog's, and a web worker's script, which
      // only the code starting it names, would never be kept, so each page's head names them too, as prefetches. But
      // PostHog's own chunks are named by a rel no browser acts on, so the service worker keeps them for offline and
      // no page downloads them ahead of needing them
      name: "name-later-code",
      transformIndexHtml: {
        order: "post",
        handler: (html, { bundle, chunk, path }) => {
          if (!bundle || !chunk)
            return
          // A data file that isn't there is left named as the source, where the rest are assets by now, which
          // would be a page that can't load
          const missing = [...html.matchAll(/href="([^"]*)" data-name="([^"]*)"/g)].filter(([, href]) => !/^(__VITE_ASSET__|\/assets\/)/.test(href))
          if (missing.length)
            throw new Error(`${path} names data not fetched yet: ${missing.map(([, href, name]) => `${name} (${href})`).join(", ")}`)
          /** The chunks reached from the page's own, following its static imports and, if asked, its dynamic ones */
          const reached = (isLater: boolean) => {
            const chunks = [chunk]
            for (const { imports, dynamicImports } of chunks)
              for (const name of isLater ? [...imports, ...dynamicImports] : imports)
                if (!chunks.some(seen => seen.fileName === name) && bundle[name]?.type === "chunk")
                  chunks.push(bundle[name])
            return chunks
          }
          const initial = new Set(reached(false))
          const chunks = reached(true)
          // A worker's script is emitted as an asset named after its module, which is in the chunk that starts it
          const stems = chunks.flatMap(({ modules }) => Object.keys(modules).flatMap(id => id.match(/\/([^/?]+)\.[cm]?[jt]s\?(?:shared)?worker/)?.[1] ?? []))
          const workers = Object.values(bundle).filter(output => output.type === "asset" && stems.some(stem => output.fileName.match(`/${stem}-[\\w-]+\\.js$`)))
          return [...chunks.filter(later => !initial.has(later)), ...workers]
            .map(later => {
              const { fileName } = later
              const polyfills = Object.entries(POLYFILLS).find(([name]) => fileName.includes(`/${name}-`))?.[1]
              // A chunk that's only PostHog's, or only stands for one of its files, as each one imported by name does
              const ids = "modules" in later ? [...Object.keys(later.modules), ...later.facadeModuleId ? [later.facadeModuleId] : []] : []
              const rel = ids.length && ids.every(id => id.includes("/node_modules/posthog-js/")) ? "kept" : "prefetch"
              return { tag: "link", attrs: polyfills ? { rel: "polyfill", href: `/${fileName}`, "data-for": polyfills } : { rel, href: `/${fileName}` }, injectTo: "head" as const }
            })
        }
      }
    },
    {
      // The service worker, from src/sw, built after the pages as one plain script at /sw.js, where they register it
      name: "service-worker",
      apply: "build",
      configResolved(config) {
        outDir = resolve(config.root, config.build.outDir)
      },
      closeBundle: () =>
        build({
          configFile: false,
          logLevel: "warn",
          publicDir: false,
          build: {
            outDir,
            emptyOutDir: false,
            target: esbuildTargets(browsers),
            rolldownOptions: {
              input: "src/sw/sw.mts",
              output: { format: "iife", entryFileNames: "sw.js" }
            }
          }
        }).then(() => {})
    },
    bruh()
  ],
  css: {
    transformer: "lightningcss",
    lightningcss: { targets: browserslistToTargets(browsers) }
  },
  build: {
    target: esbuildTargets(browsers),
    cssMinify: "lightningcss",
    // Published beside the code, as the code is open source anyway, so PostHog fetches them to read errors' stacks
    sourcemap: true,
    // Data files are always files of their own, never inlined, so the service worker keeps and versions them as
    // it does code, and a page can tell a newer build's data from its code (src/shell/build.mts)
    assetsInlineLimit: file => file.endsWith(".json") ? false : undefined,
    rolldownOptions: {
      output: {
        codeSplitting: { groups: [{ name: packageChunk, debugName: "packages" }] }
      }
    },
    // maplibre alone is just over 1 MB
    chunkSizeWarningLimit: 1100
  },
  // The Worker's API, from `npm run worker`, as the built site gets it from the same origin
  server: {
    proxy: {
      "/api": "http://localhost:8787"
    }
  },
  worker: {
    format: "es"
  },
  optimizeDeps: {
    exclude: ["bruh"]
  },
  // The Worker's WebAssembly and fonts are made modules above, rather than left to Node with the rest of node_modules.
  // bruh is left to Node as it is from node_modules, while it's linked from its checkout (package.json), so a test
  // that loads a page's modules afresh still shares the one bruh with them. What imports #api in a test is a page's
  // code, which calls the Worker as a page does, through the browser's proxy, so a test answers its fetches
  test: {
    alias: { "#api": resolve(import.meta.dirname, "src/shell/api.mts") },
    // No unit test asks anything of anywhere but this machine, whatever the code it tests would ask
    setupFiles: ["tests/worker/guard.mts"],
    // Properties that search hard take their time on a busy machine, and a timeout would pass for a known bug's failure
    testTimeout: 30_000,
    server: { deps: { inline: [/\.(wasm|woff)$/], external: [/\/bruh\/packages\/bruh\/dist\//] } }
  }
})

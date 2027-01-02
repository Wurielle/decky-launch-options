import { execFileSync, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { extname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import react from "@vitejs/plugin-react"
import { build } from "vite"
import { grantArtwork } from "./artwork.mjs"
import { preview } from "./overlay.mjs"
import { seed } from "./fixture.mjs"

const args = process.argv.slice(2).filter((arg) => arg !== "--")
if (args.length && (args.length !== 1 || args[0] !== "--fixtures"))
  throw new Error("Usage: pnpm dev:browser [--fixtures]")
const fixtures = args.length === 1
const target = resolve(
  process.env.CARGO_TARGET_DIR || "node_modules/.cache/browser-rust",
)
execFileSync(
  "cargo",
  [
    "build",
    "--locked",
    "--manifest-path",
    "src-tauri/Cargo.toml",
    "--example",
    "browser",
    "--target-dir",
    target,
  ],
  { stdio: "inherit", env: { CARGO_PROFILE_DEV_DEBUG: "0", ...process.env } },
)

const home = mkdtempSync(join(tmpdir(), "dlo-browser-"))
process.on("exit", () =>
  rmSync(home, { recursive: true, force: true, maxRetries: 3 }),
)
if (fixtures) seed(home)
const binary = process.platform === "win32" ? "browser.exe" : "browser"
const backend = spawn(
  join(target, "debug/examples", binary),
  fixtures ? ["--fixtures"] : [],
  {
    cwd: home,
    windowsHide: true,
    env: {
      ...process.env,
      TEMP: home,
      TMP: home,
      TMPDIR: home,
      ...(fixtures && { HOME: home, USERPROFILE: home }),
    },
    stdio: ["pipe", "pipe", "ignore"],
  },
)

// One length-prefixed response per line sent, including for errors and raw images.
async function* frames() {
  let pending = Buffer.alloc(0)
  for await (const chunk of backend.stdout) {
    pending = Buffer.concat([pending, chunk])
    while (pending.length >= 4) {
      const end = 4 + pending.readUInt32BE()
      if (pending.length < end) break
      yield pending.subarray(4, end)
      pending = pending.subarray(end)
    }
  }
}
const replies = frames()
async function native(request) {
  backend.stdin.write(JSON.stringify(request) + "\n")
  const reply = await replies.next()
  if (reply.done) throw new Error("Rust backend stopped")
  if (request.command === "artwork") return reply.value
  const result = JSON.parse(reply.value.toString())
  if ("Err" in result) throw new Error(result.Err)
  return result.Ok
}
const invoke = fixtures ? native : preview(native)
let pending = Promise.resolve()
let artwork = new Map()
async function dispatch(request) {
  try {
    if (request.command === "artwork")
      throw new Error("Unsupported browser request")
    const result = await invoke(request)
    if (!fixtures && request.command === "get_library") {
      // Only the authenticated library response grants per-image URLs.
      artwork = grantArtwork(result.games, artwork)
    }
    return { Ok: result }
  } catch (error) {
    return { Err: error.message }
  }
}

const token = randomBytes(32).toString("hex")
const clients = new Set()
const mime = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
}
let files = new Map()
const server = createServer(async (req, res) => {
  const host = "127.0.0.1:" + server.address().port
  const origin = "http://" + host
  const fail = (code) => res.writeHead(code).end()
  res.setHeader("Cache-Control", "no-store")
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin")
  res.setHeader("Referrer-Policy", "no-referrer")
  res.setHeader("X-Content-Type-Options", "nosniff")
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'",
  )
  if (
    req.headers.host !== host ||
    (req.headers.origin !== undefined && req.headers.origin !== origin)
  )
    return fail(403)

  if (req.method === "GET") {
    const asset = artwork.get(req.url)
    if (asset) {
      if (
        req.headers["sec-fetch-site"] !== "same-origin" ||
        req.headers["sec-fetch-dest"] !== "image"
      )
        return fail(403)
      try {
        const image = await native({ command: "artwork", ...asset })
        if (!image.length) return fail(404)
        const type = asset.logo ? "image/png" : "image/jpeg"
        res.writeHead(200, { "Content-Type": type }).end(image)
      } catch {
        fail(503)
      }
      return
    }
    if (req.url === "/reload") {
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      res.flushHeaders()
      clients.add(res)
      res.on("close", () => clients.delete(res))
      return
    }
    const file = req.url === "/" ? "/index.html" : req.url
    if (!files.has(file)) return fail(404)
    res
      .writeHead(200, { "Content-Type": mime[extname(file)] })
      .end(files.get(file))
    return
  }
  if (req.method !== "POST" || req.url !== "/api") return fail(404)
  if (
    req.headers.origin !== origin ||
    req.headers.authorization !== "Bearer " + token
  )
    return fail(403)
  if (req.headers["content-type"] !== "application/json") return fail(415)
  try {
    let size = 0
    const chunks = []
    for await (const chunk of req) {
      size += chunk.length
      if (size > (fixtures ? 1 : 16) * 1024 * 1024) return fail(413)
      chunks.push(chunk)
    }
    const request = JSON.parse(Buffer.concat(chunks).toString())
    // Serialize the overlay's read/compare/edit sequence across tabs.
    pending = pending.then(() => dispatch(request))
    const result = await pending
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(result))
  } catch {
    fail(400)
  }
})

let watcher
let stopping = false
async function stop(code) {
  if (stopping) return
  stopping = true
  server.close()
  server.closeAllConnections()
  // EOF lets Rust reap its preview interpreter and release the temporary runtime.
  if (backend.exitCode === null && backend.signalCode === null) {
    const exited = new Promise((resolve) => backend.once("exit", resolve))
    backend.stdin.end()
    const fallback = setTimeout(() => backend.kill(), 6000)
    await exited
    clearTimeout(fallback)
  }
  await watcher?.close()
  process.exit(code)
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.on(signal, () => stop(0))
backend.on("exit", (_, signal) => stop(signal === "SIGINT" ? 0 : 1))

if (fixtures) {
  const library = await invoke({ command: "get_library" })
  if (!library.canWrite || library.ipcConnected)
    throw new Error("Failed to load the writable offline sample library")
}
const label = fixtures ? "Sample library · Browser preview" : "Browser preview"
// Serve only emitted assets. No Vite filesystem, editor or IPC endpoints.
watcher = await build({
  configFile: false,
  envDir: false,
  logLevel: "warn",
  resolve: { alias: { "@tauri-apps/api/core": resolve("browser/core.mjs") } },
  define: {
    localStorage: "sessionStorage",
    "import.meta.env.DLO_PLATFORM": JSON.stringify(process.platform),
  },
  plugins: [
    react(),
    {
      name: "browser-preview",
      transformIndexHtml: (html) =>
        html
          .replace(
            "<title>Launch Options",
            "<title>Launch Options · Browser preview",
          )
          .replace(
            "<body>",
            `<body>
        <style>html{--preview-height:26px}
        #preview{position:sticky;top:0;z-index:4;background:#192c38;color:#c5eafb;text-align:center;font:500 12px/26px system-ui;height:var(--preview-height);white-space:nowrap;overflow:hidden}</style>
        <div id="preview" role="status"${fixtures ? " data-fixtures" : ""}>${label} · Temporary edits only</div>`,
          ),
      writeBundle(_, bundle) {
        files = new Map([["/icon.svg", readFileSync("public/icon.svg")]])
        for (const [name, asset] of Object.entries(bundle)) {
          if (mime[extname(name)])
            files.set(
              "/" + name,
              asset.type === "chunk" ? asset.code : asset.source,
            )
        }
        for (const client of clients) client.write("data: reload\n\n")
        if (!server.listening)
          server.listen(0, "127.0.0.1", () => {
            const url = "http://127.0.0.1:" + server.address().port + "/"
            const link = join(home, "open.html")
            // Keep the bearer out of terminal logs, HTTP requests for HTML, and Referer.
            writeFileSync(
              link,
              `<!doctype html><meta name="referrer" content="no-referrer">
              <meta http-equiv="refresh" content="0;url=${url}#${token}">`,
              { mode: 0o600 },
            )
            console.log(label + " · temporary edits only · " + url)
            console.log("Open " + pathToFileURL(link).href)
            console.log(
              "Press Ctrl+C to stop the session and delete the test data.",
            )
          })
      },
    },
  ],
  build: {
    outDir: join(home, "dist"),
    emptyOutDir: true,
    watch: {},
    minify: false,
    copyPublicDir: false,
  },
})
watcher.on("event", (event) => {
  if (event.code === "ERROR") console.error(event.error)
})

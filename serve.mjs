// Tiny static server for the landing page: `node serve.mjs`, no dependencies.
import { createReadStream, statSync } from "node:fs"
import { createServer } from "node:http"
import { extname, join, normalize, sep } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("./landing", import.meta.url))
const port = Number(process.env.PORT) || 4173
const types = { ".html": "text/html; charset=utf-8", ".jpg": "image/jpeg", ".mp4": "video/mp4", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".png": "image/png" }

createServer((req, res) => {
  const path = new URL(req.url, "http://localhost").pathname
  const file = normalize(join(root, path === "/" ? "index.html" : path))
  const stat = file.startsWith(root + sep) ? statSync(file, { throwIfNoEntry: false }) : undefined
  if (!stat?.isFile()) return res.writeHead(404).end("Not found")

  const headers = { "Content-Type": types[extname(file)] ?? "application/octet-stream", "Accept-Ranges": "bytes" }
  // Safari plays video only when the server answers range requests
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "")
  const start = range ? Number(range[1]) : 0
  const end = range?.[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1
  if (start > end) return res.writeHead(416, { "Content-Range": `bytes */${stat.size}` }).end()

  if (range) headers["Content-Range"] = `bytes ${start}-${end}/${stat.size}`
  res.writeHead(range ? 206 : 200, { ...headers, "Content-Length": end - start + 1 })
  createReadStream(file, { start, end }).pipe(res)
}).listen(port, () => console.log(`Лендинг: http://localhost:${port}`))

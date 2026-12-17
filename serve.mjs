// Static server for local use: node serve.mjs [port]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";

const root = import.meta.dirname, port = +(process.argv[2] ?? 5173);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json", ".png": "image/png" };
createServer(async (req, res) => {
  try {
    const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname));
    if (path.split(sep).some((p) => p.startsWith("."))) throw 0;
    const body = await readFile(join(root, path === sep ? "index.html" : path));
    res.writeHead(200, { "Content-Type": types[extname(path)] ?? (path === sep ? types[".html"] : "application/octet-stream"), "Cache-Control": "no-cache" }).end(body);
  } catch { res.writeHead(404).end("not found"); }
}).listen(port, "127.0.0.1", () => console.log(`http://localhost:${port}`));

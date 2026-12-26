import { join } from "node:path";
import { PAGE_BIND, PAGE_PORT, PAGE_URL, PAGES } from "./config.ts";

/** Guide pages on the tailnet address (DRAW_CHANGE_BIND). There is no list of guides; a page needs its id. */
export function servePages(port = PAGE_PORT) {
  const hosts = new Set([new URL(PAGE_URL).host]);
  const server = Bun.serve({
    hostname: PAGE_BIND, port,
    async fetch(req) {
      const url = new URL(req.url);
      // The Host check blocks DNS rebinding from a browser.
      if (!hosts.has(req.headers.get("host") ?? "")) return new Response("bad host", { status: 403 });
      if (req.method !== "GET" || !/^\/(?:[0-9a-f]{12}(?:\.html|-\d{1,2}-(?:light|dark)\.svg)|mermaid\.min\.js)$/.test(url.pathname)) return new Response("not found", { status: 404 });
      const file = Bun.file(join(PAGES, url.pathname));
      if (!(await file.exists())) return new Response("not found or older than 30 days", { status: 404 });
      return new Response(file, { headers: { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "private, max-age=60",
        // An SVG that is opened by itself must not run anything.
        ...(url.pathname.endsWith(".svg") ? { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; sandbox" } : {}) } });
    },
  });
  for (const h of [PAGE_BIND, "localhost", "vps"]) hosts.add(`${h}:${server.port}`);
  return server;
}

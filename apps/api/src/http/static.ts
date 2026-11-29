import { Effect, FileSystem, Option, Path } from "effect";
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http";

// Serves the built panel (apps/web/dist) with the strict CSP (FR-006). Unknown paths get index.html so the SPA router
// can resolve them. /rpc, /rpc/ws, /health and /api/auth are more specific routes, so they are never shadowed.
export const PANEL_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'";

// ponytail: a fixed list of the types the panel build ships; add a type when the build starts emitting one.
const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

// Reads through the Effect FileSystem and Path services (AGENTS.md: no Bun-native file API in operation code).
export const staticRoute = (webDist: string) =>
  HttpRouter.add("GET", "/*", (request: HttpServerRequest.HttpServerRequest) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = path.resolve(webDist);
      const pathname = new URL(request.url, "http://panel").pathname;
      // Resolved inside the dist folder only: a path that climbs out falls back to index.html.
      const candidate = path.resolve(root, `.${pathname}`);
      const inside = pathname !== "/" && candidate.startsWith(`${root}${path.sep}`);
      const info = inside ? yield* fs.stat(candidate).pipe(Effect.option) : Option.none();
      const file =
        Option.isSome(info) && info.value.type === "File"
          ? candidate
          : path.join(root, "index.html");
      const bytes = yield* fs.readFile(file);
      return HttpServerResponse.uint8Array(bytes, {
        contentType: CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream",
        headers: { "content-security-policy": PANEL_CSP },
      });
    }).pipe(Effect.orDie),
  );

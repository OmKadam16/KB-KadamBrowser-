// Shared by the tests: a local fixture site, a temp profile and Chrome.
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { findChrome } from "../dist/cdp.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

export const chrome = findChrome();

/** Serves test/fixtures on a free port; resolves to its origin and a stop function. */
export async function serveFixtures() {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://x");
    const path = url.pathname;
    // /slow?ms=4000: answers after a while (a picture that takes long to come).
    if (path === "/slow") {
      setTimeout(() => response.writeHead(200, { "content-type": "image/gif" }).end(Buffer.from("R0lGODlhAQABAAAAACw=", "base64")), Number(url.searchParams.get("ms") ?? 3000));
      return;
    }
    const file = join(FIXTURES, path === "/" ? "index.html" : path.slice(1));
    if (!file.startsWith(FIXTURES) || !existsSync(file)) {
      response.writeHead(404, { "content-type": "text/html" }).end("<title>Not found</title><h1>Not found</h1>");
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(readFileSync(file));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  return { origin: `http://127.0.0.1:${port}`, stop: () => new Promise((done) => server.close(done)) };
}

export function tempProfile() {
  return mkdtempSync(join(tmpdir(), "kadam-browse-test-"));
}

export function removeProfile(path) {
  try { rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* Chrome may still be writing; the OS cleans tmp */ }
}

// Shared by the tests: a local fixture site, a temp profile and Chrome.
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { findChrome } from "../dist/cdp.js";
import { appState, handleApp } from "./apps.mjs";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

export const chrome = findChrome();

/** Serves test/fixtures on a free port; resolves to its origin and a stop function. */
export async function serveFixtures() {
  /** What forms sent to /submit, oldest first. */
  const received = [];
  let state = appState();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://x");
    const path = url.pathname;
    // The end-to-end apps' JSON (test/apps.mjs).
    if (path.startsWith("/api/") && path !== "/api/ping" && await handleApp(request, response, url, state, received)) return;
    // /slow?ms=4000: answers after a while (a picture that takes long to come).
    if (path === "/slow") {
      setTimeout(() => response.writeHead(200, { "content-type": "image/gif" }).end(Buffer.from("R0lGODlhAQABAAAAACw=", "base64")), Number(url.searchParams.get("ms") ?? 3000));
      return;
    }
    // POST /submit: a form sent here is kept (fields, and file names with their first bytes) and thanked.
    if (path === "/submit" && request.method === "POST") {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const body = Buffer.concat(chunks);
        const type = request.headers["content-type"] ?? "";
        const fields = {};
        const files = {};
        if (type.startsWith("multipart/form-data")) {
          const boundary = "--" + /boundary=(.+)$/.exec(type)[1];
          for (const part of body.toString("latin1").split(boundary).slice(1, -1)) {
            const [head, ...rest] = part.split("\r\n\r\n");
            const value = rest.join("\r\n\r\n").replace(/\r\n$/, "");
            const name = /name="([^"]*)"/.exec(head)?.[1];
            const filename = /filename="([^"]*)"/.exec(head)?.[1];
            if (name === undefined) continue;
            if (filename !== undefined) files[name] = { filename, size: value.length, start: value.slice(0, 40) };
            else fields[name] = value;
          }
        } else {
          for (const [name, value] of new URLSearchParams(body.toString("utf8"))) fields[name] = value;
        }
        received.push({ fields, files });
        const thanks = `<!doctype html><title>Thanks</title><main><h1>Thanks, ${String(fields.name ?? "").replace(/[<&]/g, "")}</h1><p>We got your message.</p></main>`;
        if (/json|fetch/.test(request.headers.accept ?? "") || request.headers["x-requested-with"] === "fetch") response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, name: fields.name ?? "" }));
        else response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(thanks);
      });
      return;
    }
    // GET /redirect?to=URL: sends the browser on (D-61: a local page that leads to another host).
    if (path === "/redirect") {
      response.writeHead(302, { location: url.searchParams.get("to") ?? "/" }).end();
      return;
    }
    // GET /api/ping: a small JSON answer, for the requests step.
    if (path === "/api/ping") {
      response.writeHead(200, { "content-type": "application/json" }).end('{"pong":true}');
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
  // reset: the apps forget their accounts, bookings and quotes (each benchmark run starts the same).
  return { origin: `http://127.0.0.1:${port}`, received, reset: () => { state = appState(); }, stop: () => new Promise((done) => { server.close(done); server.closeAllConnections(); }) };
}

export function tempProfile() {
  return mkdtempSync(join(tmpdir(), "kadam-browse-test-"));
}

export function removeProfile(path) {
  try { rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* Chrome may still be writing; the OS cleans tmp */ }
}

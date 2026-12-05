// D-67: browse's own Chrome does not stay open: not after the client leaves, not when idle, not after a killed
// server. Processes are found by the temp profile each test makes, so no other Chrome is ever looked at.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { BrowseSession } from "../dist/session.js";
import { chrome, tempProfile, removeProfile } from "./helpers.mjs";

const skip = chrome === null || process.platform === "win32" ? "needs Chrome and ps" : false;
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const running = (profile) => spawnSync("ps", ["-axo", "pid=,command="], { encoding: "utf8", maxBuffer: 1 << 25 }).stdout
  .split("\n").filter((line) => line.includes(`--user-data-dir=${profile}`)).map((line) => Number(line.trim().split(/\s+/)[0]));
async function until(check, ms = 8000) {
  for (let waited = 0; waited < ms; waited += 100) { if (check()) return true; await sleep(100); }
  return check();
}
const gone = (profile) => until(() => running(profile).length === 0);

function client(profile, extra = []) {
  const child = spawn(process.execPath, [CLI, "--headless", "--profile", profile, ...extra], { stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map();
  createInterface({ input: child.stdout }).on("line", (line) => { const message = JSON.parse(line); waiting.get(message.id)?.(message); });
  const exited = new Promise((done) => child.on("exit", done));
  let next = 0;
  return {
    child,
    exited,
    browse(steps) {
      const id = ++next;
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "browse", arguments: { steps } } })}\n`);
      return new Promise((resolve) => waiting.set(id, (message) => resolve(message.result.content[0].text)));
    },
  };
}

async function withProfile(work) {
  const profile = tempProfile();
  try {
    await work(profile);
  } finally {
    for (const pid of running(profile)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
    removeProfile(profile);
  }
}

test("when the client disconnects, Chrome is gone by the time the server has exited", { skip }, () => withProfile(async (profile) => {
  const mcp = client(profile);
  await mcp.browse("outline");
  assert.ok(running(profile).length > 0);
  mcp.child.stdin.end();
  await mcp.exited;
  assert.ok(await gone(profile), String(running(profile)));
}));

test("a client that leaves during a long wait does not keep Chrome open", { skip }, () => withProfile(async (profile) => {
  const mcp = client(profile);
  await mcp.browse("outline");
  void mcp.browse('wait for "never there" 60');
  await sleep(300);
  const began = Date.now();
  mcp.child.stdin.end();
  await mcp.exited;
  assert.ok(Date.now() - began < 12000, String(Date.now() - began));
  assert.ok(await gone(profile));
}));

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  test(`${signal} closes Chrome too, also while it is still starting`, { skip }, () => withProfile(async (profile) => {
    const mcp = client(profile);
    await until(() => running(profile).length > 0);
    mcp.child.kill(signal);
    await mcp.exited;
    assert.ok(await gone(profile), String(running(profile)));
  }));
}

test("an idle server closes its Chrome, and the next call gets a new one and says so", { skip }, () => withProfile(async (profile) => {
  const mcp = client(profile, ["--idle-minutes", "0.03"]);
  await mcp.browse("outline");
  assert.ok(await gone(profile), "still open while idle");
  assert.equal(mcp.child.exitCode, null);
  assert.match(await mcp.browse("outline"), /closed after a quiet spell/);
  assert.doesNotMatch(await mcp.browse("outline"), /quiet spell/);
  mcp.child.stdin.end();
  await mcp.exited;
  assert.ok(await gone(profile));
}));

test("a window two sessions use closes when the last one leaves", { skip }, () => withProfile(async (profile) => {
  const first = new BrowseSession({ chrome, profile, headless: true });
  const second = new BrowseSession({ chrome, profile, headless: true });
  await first.run("outline");
  await second.run("outline");
  await first.close();
  assert.ok(running(profile).length > 0, "closed under the second session");
  assert.equal((await second.run("outline")).failed, false);
  await second.close();
  assert.ok(await gone(profile));
}));

test("a window left by a killed server is taken over and closed by the next one", { skip }, () => withProfile(async (profile) => {
  const mcp = client(profile);
  await mcp.browse("outline");
  mcp.child.kill("SIGKILL");
  await mcp.exited;
  const next = client(profile);
  await next.browse("outline");
  next.child.stdin.end();
  await next.exited;
  assert.ok(await gone(profile), String(running(profile)));
}));

test("a window closed by hand is replaced at the next call", { skip }, () => withProfile(async (profile) => {
  const session = new BrowseSession({ chrome, profile, headless: true });
  await session.run("outline");
  for (const pid of running(profile)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
  await gone(profile);
  await sleep(300);
  assert.equal((await session.run("outline")).failed, false);
  await session.close();
  assert.ok(await gone(profile));
}));

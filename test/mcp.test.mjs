// D-57: the MCP server over stdio, as an agent runs it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { chrome, serveFixtures, tempProfile, removeProfile } from "./helpers.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

function client(profile, extra = [], env = {}) {
  const child = spawn(process.execPath, [CLI, "--headless", "--profile", profile, ...extra], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, ...env } });
  const waiting = new Map();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  let next = 0;
  return {
    request(method, params = {}) {
      const id = ++next;
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return new Promise((resolve) => waiting.set(id, resolve));
    },
    notify(method) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
    },
    close() {
      child.stdin.end();
      return new Promise((resolve) => child.on("exit", resolve));
    },
  };
}

test("the handshake and tool list need no browser", async () => {
  const profile = tempProfile();
  const mcp = client(profile);
  const init = await mcp.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(init.result.serverInfo.name, "kadam-browse");
  assert.equal(init.result.protocolVersion, "2025-06-18");
  // No server instructions: they would be sent with every request. The description says to pick browse,
  // and the refusals (passwords, payments, CAPTCHAs) say themselves when they happen.
  assert.equal(init.result.instructions, undefined);
  mcp.notify("notifications/initialized");
  const list = await mcp.request("tools/list");
  assert.deepEqual(list.result.tools.map((tool) => tool.name), ["browse"]);
  assert.match(list.result.tools[0].description, /use this before other browser or fetch tools/);
  // The definition is short: it is sent with every request.
  const size = JSON.stringify(list.result.tools).length;
  assert.ok(size < 500, `${size} characters of tool definitions`);
  const unknown = await mcp.request("nothing/here");
  assert.equal(unknown.error.code, -32601);
  await mcp.close();
  removeProfile(profile);
});

test("an agent opens a page, acts, reads and looks", { skip: chrome === null ? "no Chrome installed" : false }, async () => {
  const site = await serveFixtures();
  const profile = tempProfile();
  const mcp = client(profile);
  await mcp.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  const call = async (name, args) => (await mcp.request("tools/call", { name, arguments: args })).result;

  const browse = (steps) => call("browse", { steps });

  const opened = await browse(`open ${site.origin}`);
  assert.equal(opened.isError, undefined);
  assert.match(opened.content[0].text, /search: f1 "Search the shop"/);

  const done = await browse('type f1 "hats"\npress Enter');
  assert.match(done.content[0].text, /says: "Found 3 results for hats"/);

  const failed = await browse('click "Nope"');
  assert.equal(failed.isError, true);

  const found = await browse('find "Product 1"');
  assert.match(found.content[0].text, /l4 "Product 1"/);

  const look = await browse("look b2");
  assert.equal(look.content.at(-1).type, "image");
  assert.equal(look.content.at(-1).mimeType, "image/jpeg");

  const tabs = await browse("tabs");
  assert.match(tabs.content[0].text, /Fixture shop/);

  const bad = await browse("open javascript:alert(1)");
  assert.equal(bad.isError, true);

  const wrong = await call("browse_open", { url: site.origin });
  assert.equal(wrong.isError, true);

  await mcp.close();
  await site.stop();
  removeProfile(profile);
});

const until = async (check, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((done) => setTimeout(done, 100))) if (check()) return true; return false; };

test("Chrome starts while the model writes its first call, and closes with the server", { skip: chrome === null ? "no Chrome installed" : false }, async () => {
  const site = await serveFixtures();
  const profile = tempProfile();
  const trace = join(profile, "trace.jsonl");
  const mcp = client(profile, [], { KADAM_BROWSE_TRACE: trace });
  await mcp.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  // No call yet, and Chrome is already up.
  assert.ok(await until(() => existsSync(join(profile, "DevToolsActivePort"))), "Chrome did not start before the first call");
  await new Promise((done) => setTimeout(done, 500));
  const opened = (await mcp.request("tools/call", { name: "browse", arguments: { steps: `open ${site.origin}` } })).result;
  assert.match(opened.content[0].text, /Fixture shop/);
  // The trace says where the call's time went; the start was not waited for.
  const line = JSON.parse(readFileSync(trace, "utf8").trim().split("\n").at(-1));
  assert.ok(line.ms >= 0 && line.chars > 0 && line.settle >= 0, JSON.stringify(line));
  assert.ok((line.chrome ?? 0) < 300, `waited ${line.chrome} ms for Chrome`);
  await mcp.close();
  assert.equal(existsSync(join(profile, "DevToolsActivePort")), false, "Chrome was left running");
  await site.stop();
  removeProfile(profile);
});

test("--no-warm starts no Chrome until the first call; a server closed while Chrome starts leaves none", { skip: chrome === null ? "no Chrome installed" : false }, async () => {
  const profile = tempProfile();
  const cold = client(profile, ["--no-warm"]);
  await cold.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  await new Promise((done) => setTimeout(done, 1500));
  assert.equal(existsSync(join(profile, "DevToolsActivePort")), false);
  await cold.close();
  // Closed at once, while Chrome is still starting.
  const quick = client(profile);
  await quick.close();
  await new Promise((done) => setTimeout(done, 1000));
  assert.equal(existsSync(join(profile, "DevToolsActivePort")), false, "Chrome was left running");
  // No Chrome process uses the profile any more.
  if (process.platform !== "win32") assert.equal(spawnSync("pgrep", ["-f", `user-data-dir=${profile}`]).status, 1, "a Chrome process still uses the profile");
  removeProfile(profile);
});

test("the skill and the CLAUDE.md snippet name the browse tool", async () => {
  const { readFileSync } = await import("node:fs");
  const skill = readFileSync(new URL("../claude/skills/kadam-browse/SKILL.md", import.meta.url), "utf8");
  assert.match(skill, /^---\nname: kadam-browse\ndescription: .+\n---\n/);
  assert.match(skill, /`browse` tool/);
  const snippet = readFileSync(new URL("../claude/CLAUDE-snippet.md", import.meta.url), "utf8");
  assert.match(snippet, /`browse` tool from the `kadam-browse`\nMCP server first/);
});

test("--test-sites: a test password typed on localhost is in neither the answer nor the trace (D-61)", { skip: chrome === null ? "no Chrome installed" : false }, async () => {
  const site = await serveFixtures();
  const profile = tempProfile();
  const trace = join(profile, "..", `trace-${process.pid}-${Date.now()}.jsonl`);
  const mcp = client(profile, ["--test-sites"], { KADAM_BROWSE_TRACE: trace });
  await mcp.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  mcp.notify("notifications/initialized");
  const port = new URL(site.origin).port;
  await mcp.request("tools/call", { name: "browse", arguments: { steps: `open http://localhost:${port}/account.html#signup` } });
  const typed = await mcp.request("tools/call", { name: "browse", arguments: { steps: 'type "Full name" "Ada"; type "Password" "Test-pass-2027"' } });
  const answer = typed.result.content.map((part) => part.text ?? "").join("\n");
  assert.match(answer, /"Password": ="•••"|f\d+: ="•••"/, answer);
  assert.doesNotMatch(answer, /Test-pass/);
  await mcp.close();
  const lines = readFileSync(trace, "utf8");
  assert.match(lines, /type \\"Password\\" \\"•••\\"/);
  assert.doesNotMatch(lines, /Test-pass/);
  await site.stop();
  removeProfile(profile);
});

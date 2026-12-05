// D-67: the bench's cleanup. Stand-in processes only, named by a temp folder of the test's own, so a benchmark
// that happens to be running is never touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

import { leftovers, lock, start, stop } from "../bench/clean.mjs";

const skip = process.platform === "win32" ? "needs ps" : false;
const CLEAN = pathToFileURL(fileURLToPath(new URL("../bench/clean.mjs", import.meta.url))).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(check, ms = 10000) {
  for (let waited = 0; waited < ms; waited += 100) { if (check()) return true; await sleep(100); }
  return check();
}
const idle = "setInterval(() => {}, 1000)";
const folder = () => mkdtempSync(join(tmpdir(), "kadam-cleantest-"));

test("stop ends a run's group, and what left the group but names the run's folder, even if it ignores SIGTERM", { skip }, async () => {
  const work = folder();
  // A parent with two children: one in its group without the folder's name, one detached with it (as Chrome is).
  const parent = spawn(process.execPath, ["-e", `
    const { spawn } = require("node:child_process");
    spawn(process.execPath, ["-e", "${idle}"], { stdio: "ignore" });
    spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); ${idle}", ${JSON.stringify(join(work, "profile"))}], { stdio: "ignore", detached: true }).unref();
    ${idle}`], { stdio: "ignore", detached: true });
  const bystander = spawn(process.execPath, ["-e", idle], { stdio: "ignore" });
  try {
    assert.ok(await until(() => leftovers(work, parent.pid).length === 3), String(leftovers(work, parent.pid).length));
    assert.deepEqual(stop(work, parent.pid, 500), []);
    assert.equal(bystander.exitCode, null);
    assert.equal(bystander.signalCode, null);
  } finally {
    stop(work, parent.pid, 0);
    bystander.kill("SIGKILL");
    rmSync(work, { recursive: true, force: true });
  }
});

test("only one bench holds the lock; a dead holder's lock is taken over", { skip }, async () => {
  const work = folder();
  const file = join(work, "lock");
  const holder = spawn(process.execPath, ["-e", `import(${JSON.stringify(CLEAN)}).then(({ lock }) => { lock(${JSON.stringify(file)}); console.log("held"); ${idle}; })`], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise((done) => holder.stdout.once("data", done));
    assert.throws(() => lock(file), /another benchmark is running/);
    holder.kill("SIGKILL");
    await new Promise((done) => holder.on("exit", done));
    lock(file)();
    lock(file)();
  } finally {
    holder.kill("SIGKILL");
    rmSync(work, { recursive: true, force: true });
  }
});

test("when the bench is killed outright, the watchdog ends what it started", { skip }, async () => {
  const work = folder();
  const bench = spawn(process.execPath, ["-e", `import(${JSON.stringify(CLEAN)}).then(({ watchdog }) => {
    watchdog(process.argv[1]);
    require("node:child_process").spawn(process.execPath, ["-e", "${idle}", require("node:path").join(process.argv[1], "profile")], { stdio: "ignore", detached: true }).unref();
    ${idle};
  })`, work], { stdio: "ignore" });
  try {
    // The stand-in run, the watchdog (it is given the folder) and nothing else.
    assert.ok(await until(() => leftovers(join(work, "profile"), 0).length === 1));
    bench.kill("SIGKILL");
    assert.ok(await until(() => leftovers(work, 0).length === 0), JSON.stringify(leftovers(work, 0)));
  } finally {
    stop(work, 0, 0);
    bench.kill("SIGKILL");
    rmSync(work, { recursive: true, force: true });
  }
});

test("a finished run's cleanup never reaches the next run, and an ended run says how it ended", { skip }, async () => {
  const [one, two] = [folder(), folder()];
  const go = (work, script) => start(process.execPath, ["-e", script, work], { cwd: work, work, timeout: 20000, linger: 300 });
  try {
    assert.equal((await go(one, "console.log('first')").done).out.trim(), "first");
    // Longer than the first run's linger: a timer left over from it would end this one.
    const second = await go(two, "setTimeout(() => console.log('second'), 1500)").done;
    assert.equal(second.out.trim(), "second", second.ended);
    assert.equal(second.ended, "exited with code 0");
    assert.equal((await go(one, "process.kill(process.pid, 'SIGKILL')").done).ended, "was ended by SIGKILL");
  } finally {
    for (const work of [one, two]) { stop(work, 0, 0); rmSync(work, { recursive: true, force: true }); }
  }
});

// D-67: a benchmark must not wear the machine down. One bench at a time, and nothing a run started is left
// behind: not claude, not a browse or Playwright server, not their Chrome.
//
// A process belongs to a run only if its command names the run's own temp folder, or it is in the process group
// the bench made for that run. Your own Chrome and profile never match either.
//
//   node bench/clean.mjs      stops whatever a killed benchmark left behind

import { spawn, spawnSync } from "node:child_process";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
/** Every run's folder starts with this. */
export const PREFIX = join(tmpdir(), "kadam-ab-");
export const LOCK = join(tmpdir(), "kadam-bench.lock");

const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function processes() {
  if (process.platform === "win32") return [];
  const table = spawnSync("ps", ["-axo", "pid=,pgid=,state=,command="], { encoding: "utf8", maxBuffer: 1 << 26 }).stdout ?? "";
  return table.split("\n").flatMap((line) => {
    const found = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    // A zombie has already ended.
    return found === null || found[3].startsWith("Z") ? [] : [{ pid: Number(found[1]), group: Number(found[2]), command: found[4] }];
  });
}

/** The processes still running that name `match` in their command, or are in process group `group`. */
export function leftovers(match, group) {
  return processes().filter((one) => one.pid !== process.pid && (one.command.includes(match) || (group > 1 && one.group === group)));
}

/** Asks them to end, then makes them. Returns the ones that are still there. Synchronous: it also runs on the way out. */
export function stop(match, group, grace = 4000) {
  for (const [signal, wait] of [["SIGTERM", grace], ["SIGKILL", 4000]]) {
    let left = leftovers(match, group);
    for (const one of left) { try { process.kill(one.pid, signal); } catch { /* gone */ } }
    for (let waited = 0; left.length > 0 && waited < wait; waited += 200) { nap(200); left = leftovers(match, group); }
    if (left.length === 0) return [];
  }
  return leftovers(match, group);
}

/**
 * Runs one program in a process group of its own, and ends everything of the run when it is over. Every timer
 * here belongs to this run: one left running would reach into the next.
 */
export function start(command, argv, { cwd, work, timeout, linger = 5000 }) {
  const child = spawn(command, argv, { cwd, stdio: ["ignore", "pipe", "pipe"], detached: true });
  const group = child.pid ?? 0;
  const done = new Promise((resolve) => {
    let out = "";
    let err = "";
    let late = false;
    let straggling;
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    const limit = setTimeout(() => { late = true; stop(work, group); }, timeout);
    // Something it started may hold the pipes open after it has ended.
    child.on("exit", () => { straggling = setTimeout(() => stop(work, group), linger); });
    child.on("error", (error) => { err += error.message; });
    child.on("close", (code, signal) => {
      clearTimeout(limit);
      clearTimeout(straggling);
      const ended = late ? `ran past ${timeout / 1000} s` : signal !== null ? `was ended by ${signal}` : `exited with code ${code}`;
      resolve({ out, err, ended, left: stop(work, group) });
    });
  });
  return { group, done };
}

/** Only one bench at a time. Returns the release; throws if another one is running. */
export function lock(file = LOCK) {
  for (let attempt = 0; ; attempt++) {
    try {
      writeFileSync(file, String(process.pid), { flag: "wx" });
      return () => { try { if (readFileSync(file, "utf8") === String(process.pid)) unlinkSync(file); } catch { /* gone */ } };
    } catch (error) {
      if (error.code !== "EEXIST" || attempt > 2) throw error;
      const holder = Number(readFileSync(file, "utf8"));
      if (holder > 0 && alive(holder)) throw new Error(`another benchmark is running (process ${holder}, lock ${file}). Wait for it: two at once stall the machine.`);
      try { unlinkSync(file); } catch { /* another took it */ }
    }
  }
}

/** A small second process that cleans up if this one is killed outright, so it cannot clean up itself. */
export function watchdog(prefix = PREFIX) {
  const child = spawn(process.execPath, [SELF, "--watch", String(process.pid), prefix], { detached: true, stdio: "ignore" });
  child.unref();
  return () => child.kill("SIGKILL");
}

if (process.argv[1] === SELF) {
  const [flag, pid, prefix] = process.argv.slice(2);
  if (flag === "--watch") {
    const timer = setInterval(() => {
      if (alive(Number(pid))) return;
      clearInterval(timer);
      stop(prefix, 0);
    }, 1000);
  } else {
    const release = lock();
    const found = leftovers(PREFIX, 0).length;
    const left = stop(PREFIX, 0);
    release();
    console.log(found === 0 ? "nothing left over from a benchmark" : `stopped ${found - left.length} left-over processes${left.length > 0 ? `; still running: ${left.map((one) => one.pid).join(", ")}` : ""}`);
  }
}

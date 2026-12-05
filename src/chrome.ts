// D-57: the Chrome that Kadam browse drives.
//
// Option 1 of D-57: a real, visible Chrome window with its own persistent
// profile, in a folder the user can see and delete. The user signs in to
// sites there once. The user's everyday Chrome and its profile are never
// touched. When a window with this profile is already open, browse attaches
// to it instead of starting another.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";

import { Connection, TabSession, type PageLink } from "./cdp.js";

export { findChrome } from "./cdp.js";

/** Where the profile lives: KADAM_BROWSE_PROFILE, or ~/Kadam/browse-profile. */
export function defaultProfile(): string {
  const chosen = process.env.KADAM_BROWSE_PROFILE;
  return chosen !== undefined && chosen !== "" ? chosen : join(homedir(), "Kadam", "browse-profile");
}

export interface Target {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly webSocketDebuggerUrl: string;
}

async function json<T>(url: string, method = "GET", timeout = 2000): Promise<T> {
  const response = await fetch(url, { method, signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error(`Chrome answered ${response.status} for ${url}`);
  return (await response.json()) as T;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * D-67: who is using a window browse started: one file per session in the profile folder, named pid-number.
 * The last one out closes the window, also a window left behind by a server that was killed. A window with
 * no such folder was not started by browse and is never closed.
 */
const USERS = "kadam-browse-users";
let sessions = 0;
/** Chromes spawned but not yet handed to a session: killed if this process ends first. */
const starting = new Set<ChildProcess>();
process.on("exit", () => { for (const child of starting) child.kill(); });

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Joins the users of a window browse started; null for a window it did not start. */
function enter(profile: string, started: boolean): string | null {
  const folder = join(profile, USERS);
  if (started) {
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder);
  } else if (!existsSync(folder)) return null;
  const mine = join(folder, `${process.pid}-${++sessions}`);
  writeFileSync(mine, "");
  return mine;
}

/** Leaves; true when no other living user is left. */
function lastOut(profile: string, mine: string): boolean {
  rmSync(mine, { force: true });
  let left: string[];
  try { left = readdirSync(join(profile, USERS)); } catch { return false; }
  for (const name of left) {
    if (alive(Number(name.split("-")[0]))) return false;
    rmSync(join(profile, USERS, name), { force: true });
  }
  return true;
}

export class BrowseChrome {
  readonly port: number;
  readonly profile: string;
  readonly headless: boolean;
  /** True when this process started the window. */
  readonly launched: boolean;
  readonly #process: ChildProcess | null;
  /** This session's file among the window's users; null for a window browse did not start (never closed). */
  #user: string | null;
  #browser: Connection | null = null;
  #closing: Promise<void> | null = null;

  private constructor(port: number, profile: string, headless: boolean, child: ChildProcess | null) {
    this.port = port;
    this.profile = profile;
    this.headless = headless;
    this.launched = child !== null;
    this.#process = child;
    this.#user = enter(profile, child !== null);
  }

  /** `windowless`: start Chrome with no window yet (the first new tab opens one), for starting it early. */
  static async start(options: { chrome: string; profile: string; headless: boolean; windowless?: boolean }): Promise<BrowseChrome> {
    mkdirSync(options.profile, { recursive: true });
    const portFile = join(options.profile, "DevToolsActivePort");
    // A window with this profile is already open: use it.
    if (existsSync(portFile)) {
      const port = Number(readFileSync(portFile, "utf8").split("\n")[0]);
      try {
        await json(`http://127.0.0.1:${port}/json/version`, "GET", 1000);
        return new BrowseChrome(port, options.profile, options.headless, null);
      } catch {
        rmSync(portFile, { force: true });
      }
    }
    const args = [
      "--remote-debugging-port=0", `--user-data-dir=${options.profile}`, "--no-first-run", "--no-default-browser-check",
      "--window-size=1280,860", ...(options.headless ? ["--headless=new", "--hide-scrollbars", "--window-size=1280,800"] : []),
      ...(options.windowless === true && !options.headless ? ["--no-startup-window"] : ["about:blank"]),
    ];
    const child = spawn(options.chrome, args, { stdio: ["ignore", "ignore", "pipe"] });
    starting.add(child);
    let output = "";
    let exited = false;
    child.stderr!.on("data", (chunk: Buffer) => { output = (output + chunk.toString()).slice(-2000); });
    child.on("exit", () => { exited = true; starting.delete(child); });
    child.on("error", () => { exited = true; starting.delete(child); });
    for (let waited = 0; waited < 20000; waited += 100) {
      if (existsSync(portFile)) {
        const port = Number(readFileSync(portFile, "utf8").split("\n")[0]);
        if (port > 0) {
          try {
            await json(`http://127.0.0.1:${port}/json/version`, "GET", 1000);
            const started = new BrowseChrome(port, options.profile, options.headless, child);
            starting.delete(child);
            return started;
          } catch {
            // Not listening yet.
          }
        }
      }
      if (exited) throw new Error(`Chrome exited before it started: ${output.trim().split("\n").at(-1) ?? ""}`);
      await sleep(100);
    }
    child.kill();
    throw new Error("Chrome did not start within 20 seconds");
  }

  /** The browser itself, for downloads. */
  async browser(): Promise<Connection> {
    if (this.#browser === null) {
      const version = await json<{ webSocketDebuggerUrl: string }>(`http://127.0.0.1:${this.port}/json/version`);
      this.#browser = await Connection.connect(version.webSocketDebuggerUrl);
    }
    return this.#browser;
  }

  readonly attached = false;

  /** Drives one tab over its own socket. */
  async page(target: Target): Promise<PageLink> {
    return Connection.connect(target.webSocketDebuggerUrl);
  }

  /** The open tabs, in the order Chrome lists them (most recently opened first). */
  async tabs(): Promise<Target[]> {
    const targets = await json<(Target & { type: string })[]>(`http://127.0.0.1:${this.port}/json/list`);
    return targets.filter((target) => target.type === "page" && !/^(devtools|chrome-extension|chrome-untrusted):/.test(target.url));
  }

  async newTab(url: string): Promise<Target> {
    return json<Target>(`http://127.0.0.1:${this.port}/json/new?${encodeURI(url)}`, "PUT");
  }

  async activate(id: string): Promise<void> {
    await fetch(`http://127.0.0.1:${this.port}/json/activate/${id}`, { signal: AbortSignal.timeout(2000) });
  }

  async closeTab(id: string): Promise<void> {
    await fetch(`http://127.0.0.1:${this.port}/json/close/${id}`, { signal: AbortSignal.timeout(2000) });
  }

  /** Whether the window still answers. */
  async answers(): Promise<boolean> {
    return json(`http://127.0.0.1:${this.port}/json/version`, "GET", 1000).then(() => true, () => false);
  }

  /**
   * Lets go of the window, and closes it when no other session uses it. Resolves when Chrome is gone.
   * A Chrome this process spawned is signalled before the first await, so it goes even if the process exits.
   */
  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    const mine = this.#user;
    if (mine === null || !lastOut(this.profile, mine)) {
      this.#browser?.close();
      return;
    }
    // The profile stays: that is where the user's sign-ins live.
    rmSync(join(this.profile, USERS), { recursive: true, force: true });
    rmSync(join(this.profile, "DevToolsActivePort"), { force: true });
    const child = this.#process;
    if (child !== null) {
      this.#browser?.close();
      if (child.exitCode !== null || child.signalCode !== null) return;
      const gone = new Promise<void>((done) => child.once("exit", () => done()));
      child.kill();
      const timer = setTimeout(() => child.kill("SIGKILL"), 4000);
      await gone;
      clearTimeout(timer);
      return;
    }
    // A window left behind by a killed server: ask it to close, and wait until it stops answering.
    try {
      const browser = await this.browser();
      await browser.send("Browser.close", {}, 3000).catch(() => undefined);
      browser.close();
      for (let waited = 0; waited < 4000 && (await this.answers()); waited += 100) await sleep(100);
    } catch {
      // It is gone already.
    }
  }
}

/** The folder of the user's everyday Chrome profile, where Chrome writes DevToolsActivePort. */
export function everydayChromeFolder(): string {
  const home = homedir();
  if (platform() === "darwin") return join(home, "Library", "Application Support", "Google", "Chrome");
  if (platform() === "win32") return join(process.env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "Google", "Chrome", "User Data");
  return join(home, ".config", "google-chrome");
}

/** Why browse cannot reach the user's Chrome, and the one switch that fixes it. */
export function attachHelp(folder: string, why: string): string {
  return `cannot use your Chrome (${why}). In your Chrome (version 144 or later), open chrome://inspect/#remote-debugging and turn on remote debugging, ` +
    `then try again and click Allow when Chrome asks. (Looked for ${join(folder, "DevToolsActivePort")}; for another browser or profile folder, start kadam-browse with --attach <folder>.) ` +
    "Nothing else was used instead.";
}

/**
 * D-59: the user's own, running Chrome, reached the way Chrome DevTools MCP's
 * --autoConnect reaches it. When the user turns on remote debugging at
 * chrome://inspect/#remote-debugging, Chrome writes DevToolsActivePort (a port
 * and a path) into its profile folder and serves one browser socket at
 * ws://127.0.0.1:<port><path>, with no /json pages; Chrome asks the user to
 * Allow each connection. Browse works in tabs it opens itself (and the tabs
 * those open), takes one of the user's own tabs only when asked by its words,
 * and never closes the user's Chrome.
 */
export class AttachedChrome {
  readonly attached = true;
  readonly headless = false;
  readonly profile: string;
  readonly #browser: Connection;
  /** Browse's own tabs: the ones it opened, the ones those opened, and ones the user named. */
  readonly #own = new Set<string>();
  /** The user's tabs among those: named with tab "words"; browse uses them but never closes them. */
  readonly #users = new Set<string>();

  private constructor(folder: string, browser: Connection) {
    this.profile = folder;
    this.#browser = browser;
  }

  /** `allowSeconds`: how long to wait for the user to click Allow (60; shorter in tests). */
  static async start(folder: string, allowSeconds = 60): Promise<AttachedChrome> {
    const portFile = join(folder, "DevToolsActivePort");
    let text: string;
    try {
      text = readFileSync(portFile, "utf8");
    } catch {
      throw new Error(attachHelp(folder, "remote debugging is off or Chrome is not running"));
    }
    const [rawPort, path] = text.split("\n").map((line) => line.trim()).filter((line) => line !== "");
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port <= 0 || port > 65535 || path === undefined || !path.startsWith("/")) {
      throw new Error(attachHelp(folder, `DevToolsActivePort says ${JSON.stringify(text.slice(0, 80))}`));
    }
    // Chrome asks the user to Allow the connection. Whether it holds the socket's handshake or its first
    // answer until then, both count against the same wait; a refused connection fails at once.
    const deadline = Date.now() + allowSeconds * 1000;
    const notAllowed = (): Error => new Error(`Chrome did not let browse in within ${allowSeconds} seconds: click Allow in the box Chrome shows, then try again. Nothing else was used instead.`);
    let browser: Connection;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const connecting = Connection.connect(`ws://127.0.0.1:${port}${path}`);
    try {
      browser = await Promise.race([
        connecting,
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(notAllowed()), allowSeconds * 1000); }),
      ]);
    } catch (error) {
      // A socket that opens after we gave up is closed again.
      void connecting.then((late) => late.close(), () => undefined);
      if (error instanceof Error && error.message.startsWith("Chrome did not let browse in")) throw error;
      throw new Error(attachHelp(folder, "Chrome is not listening; it may have closed, or remote debugging was turned off"));
    } finally {
      clearTimeout(timer);
    }
    try {
      await browser.send("Target.getTargets", {}, Math.max(1000, deadline - Date.now()));
    } catch {
      browser.close();
      throw notAllowed();
    }
    const chrome = new AttachedChrome(folder, browser);
    // A tab opened from one of browse's tabs (a link with target=_blank) is browse's too.
    browser.on("Target.targetCreated", (params) => {
      const info = params.targetInfo as { targetId: string; type: string; openerId?: string };
      if (info.type === "page" && info.openerId !== undefined && chrome.#own.has(info.openerId)) chrome.#own.add(info.targetId);
    });
    await browser.send("Target.setDiscoverTargets", { discover: true }).catch(() => undefined);
    return chrome;
  }

  async browser(): Promise<Connection> {
    return this.#browser;
  }

  async #all(): Promise<(Target & { type: string; openerId?: string | undefined })[]> {
    const result = await this.#browser.send("Target.getTargets");
    return (result.targetInfos as { targetId: string; type: string; url: string; title: string; openerId?: string }[])
      .filter((info) => info.type === "page" && !/^(devtools|chrome|chrome-extension|chrome-untrusted):/.test(info.url))
      .map((info) => ({ id: info.targetId, url: info.url, title: info.title, type: info.type, openerId: info.openerId, webSocketDebuggerUrl: "" }));
  }

  /** Browse's own tabs only. */
  async tabs(): Promise<Target[]> {
    const all = await this.#all();
    for (const tab of all) if (tab.openerId !== undefined && this.#own.has(tab.openerId)) this.#own.add(tab.id);
    return all.filter((tab) => this.#own.has(tab.id));
  }

  /** How many of the user's own tabs browse leaves alone. */
  async othersCount(): Promise<number> {
    return (await this.#all()).filter((tab) => !this.#own.has(tab.id)).length;
  }

  /** One of the user's own tabs, named by words in its title or address. */
  async adopt(words: string): Promise<Target | string> {
    const want = words.toLowerCase();
    const found = (await this.#all()).filter((tab) => !this.#own.has(tab.id) && (tab.title.toLowerCase().includes(want) || tab.url.toLowerCase().includes(want)));
    if (found.length === 0) return `none of your tabs says ${JSON.stringify(words)} in its title or address`;
    if (found.length > 1) return `${found.length} of your tabs say ${JSON.stringify(words)}: ${found.slice(0, 5).map((tab) => JSON.stringify(tab.title.slice(0, 40))).join(", ")}; say more words`;
    this.#own.add(found[0]!.id);
    this.#users.add(found[0]!.id);
    return found[0]!;
  }

  async newTab(url: string): Promise<Target> {
    const result = await this.#browser.send("Target.createTarget", { url });
    const id = String(result.targetId);
    this.#own.add(id);
    return { id, url, title: "", webSocketDebuggerUrl: "" };
  }

  async page(target: Target): Promise<PageLink> {
    return TabSession.attach(this.#browser, target.id);
  }

  async activate(id: string): Promise<void> {
    await this.#browser.send("Target.activateTarget", { targetId: id }).catch(() => undefined);
  }

  /** True for a tab of the user's that browse was told to use. */
  isUsers(id: string): boolean {
    return this.#users.has(id);
  }

  async closeTab(id: string): Promise<void> {
    if (!this.#own.has(id) || this.#users.has(id)) return;
    await this.#browser.send("Target.closeTarget", { targetId: id }).catch(() => undefined);
    this.#own.delete(id);
  }

  /** Lets go of the user's Chrome; it and its tabs stay open. */
  close(): void {
    this.#browser.close();
  }
}

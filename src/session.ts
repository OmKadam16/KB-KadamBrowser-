// D-57: one agent's use of the browser: open, steps, read, find, look, tabs.
//
// Every step is answered with only what changed. A new page is answered with
// its outline once, at the end of the steps that reached it.

import { AttachedChrome, BrowseChrome, type Target } from "./chrome.js";
import { type PageLink } from "./cdp.js";
import { CAPTCHA, changedTemplates, describeChange, isNewPage, normalizeUrl, quote, splitSteps, splitWords, template, token, type Snapshot, type Word } from "./describe.js";
import { PAGE_SCRIPT } from "./page-script.js";
import { hasReturn, hintable, isPlan, parsePlan, repeatHint, rowsHint, runPlan, type PlanHost, type Row, type Target as ClickTarget } from "./plan.js";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, resolve as resolvePath, sep } from "node:path";

/** Files browse will not upload, whatever the step says: hidden folders (.ssh, .aws), keys and secrets. */
const SECRET_FILE = /(^|[\\/])\.[^\\/]+|id_(rsa|dsa|ecdsa|ed25519)|\.(pem|key|p12|pfx|kdbx|keychain(-db)?)$|credential|secret|password|token/i;

interface HandleState {
  keys: Record<string, string>;
  next: Record<string, number>;
}

export interface SessionOptions {
  readonly chrome: string;
  readonly profile: string;
  readonly headless: boolean;
  /** D-59: the folder of the user's own running Chrome to attach to (its DevToolsActivePort), instead of browse's own window. */
  readonly attach?: string | undefined;
  /** Lines of outline at most (default 80). */
  readonly maxLines?: number;
  /** D-61: type test passwords and test cards, only on pages of a local development host (isTestSite). Off by default. */
  readonly testSites?: boolean;
  /** D-63: read if, repeat, for each row, remember and return in the steps. Off by default. */
  readonly blocks?: boolean;
}

/** D-61: localhost, 127.0.0.1, [::1], *.localhost or *.test over http(s), by the exact host of the address. */
export function isTestSite(url: string): boolean {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  return /^https?:$/.test(parsed.protocol) && /^(localhost|127\.0\.0\.1|\[::1\])$|\.(localhost|test)$/.test(parsed.hostname);
}

const KEYS: Readonly<Record<string, { key: string; code: string; keyCode: number; text?: string }>> = {
  enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" }, tab: { key: "Tab", code: "Tab", keyCode: 9 },
  escape: { key: "Escape", code: "Escape", keyCode: 27 }, esc: { key: "Escape", code: "Escape", keyCode: 27 },
  space: { key: " ", code: "Space", keyCode: 32, text: " " }, backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  delete: { key: "Delete", code: "Delete", keyCode: 46 }, arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 }, arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 }, down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 }, left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 }, home: { key: "Home", code: "Home", keyCode: 36 },
  end: { key: "End", code: "End", keyCode: 35 }, pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 },
};
const MODIFIERS: Readonly<Record<string, number>> = { alt: 1, option: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 };

/** A step that did not do what was asked: the steps after it are not run. */
const FAILED = /^(cannot |nothing here |will not |several things |no option |unknown step|[a-z]\d+ is not on this page|(click|hover|type|select|press|find|scroll|wait|open|read|look|tab|close|drag|upload|resize|check|uncheck)( at)? needs |there is no (page|tab)|wait takes|failed: |"[^"]*" is still on the page)/;

/** The page as a call's steps follow it. */
interface Running { current: Snapshot; moved: boolean }

interface Frame { readonly session: string; readonly id: string; url: string }
interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

const FRAME_SKIP = /doubleclick|googlesyndication|googleads|adservice|amazon-adsystem|adnxs|criteo|taboola|outbrain|moatads|recaptcha|hcaptcha|challenges\.cloudflare|turnstile|arkoselabs|funcaptcha|captcha/i;

/** Runs on a frame's element: where its content starts in the window, and whether it shows. */
const FRAME_BOX = `function () {
  const box = this.getBoundingClientRect();
  let x = box.left + this.clientLeft, y = box.top + this.clientTop;
  for (let win = this.ownerDocument.defaultView; win && win !== window && win.frameElement; win = win.frameElement.ownerDocument.defaultView) {
    const outer = win.frameElement.getBoundingClientRect();
    x += outer.left + win.frameElement.clientLeft; y += outer.top + win.frameElement.clientTop;
  }
  return { x, y, width: box.width, height: box.height, shown: box.width > 2 && box.height > 2 && this.checkVisibility({ opacityProperty: true, visibilityProperty: true }) };
}`;

export interface Picture {
  readonly data: string;
  readonly width: number;
  readonly height: number;
}

interface StepResult {
  lines: string[];
  after?: Snapshot;
  moved?: boolean;
  /** The step showed the page (read, find, look, outline): no outline is needed after it. */
  shown?: boolean;
  image?: Picture;
}

/** How long a page must stay unchanged, once loaded, to count as settled (longer than a 300 ms ticker). */
const QUIET_MS = 300;
/** A step with more steps after it in the same call: its answer is not the last word, so a shorter quiet will do. */
const QUIET_BETWEEN_MS = 150;

/** The line that says which step an answer is of; an open step's answer says where it is. */
const echo = (step: string): string[] => (/^open\b/i.test(step) ? [] : [`> ${step.length > 60 ? step.slice(0, 57) + "..." : step}`]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** click the checkbox for "buy milk": the kinds a step can name. */
const KINDS = /\b(checkbox|check box|box|toggle|radio|button|link|field)\b/i;

export class BrowseSession {
  readonly #options: SessionOptions;
  #chrome: BrowseChrome | AttachedChrome | null = null;
  #page: PageLink | null = null;
  #tab = "";
  #state: HandleState = { keys: {}, next: {} };
  /** Notes from events (native boxes, downloads) since the last step. */
  #notes: string[] = [];
  #acceptNext = false;
  /** The text to answer the next prompt box with (accept "text"). */
  #acceptText: string | null = null;
  /** The page's console messages and errors since it loaded (the console step). */
  #console: string[] = [];
  /** The page's own requests since it loaded, with what came back (the requests step). */
  #netLog = new Map<string, { method: string; url: string; type: string; status: string }>();
  /** Requests in flight: when each started, and whether it only holds up a page that is still loading (scripts, styles). */
  #requests = new Map<string, { at: number; early: boolean }>();
  /** The window starting in the background (warm), so the first call need not wait for it. */
  #starting: Promise<void> | null = null;
  #closed = false;
  /** How long each part of the last call took, in ms (for KADAM_BROWSE_TRACE and the benchmark). */
  timings: Record<string, number> = {};
  /** True while a step that is not the call's last one runs. */
  #between = false;
  #introduced = false;
  /** Picture pixels per window pixel in the last look at the window, for `click at x y`. */
  #lookScale = 1;
  /** The last step was a hover, so a menu may be open. */
  #hovered = false;
  /** The page as the last call left it, and the templates of text it changes by itself. */
  #last: Snapshot | null = null;
  /** Handles the agent could have seen before this call: a handle new in this call is a guess. */
  #known = new Set<string>();
  #now: Snapshot | null = null;
  #live = new Set<string>();
  #liveDoc = "";
  /** Frames from other sites inside the tab, by their DevTools session. */
  #frames = new Map<string, Frame>();

  constructor(options: SessionOptions) {
    this.#options = options;
  }

  get chrome(): BrowseChrome | AttachedChrome | null {
    return this.#chrome;
  }

  /** Adds the time `work` takes to the part `label` of this call's timings. */
  async #timed<T>(label: string, work: () => Promise<T>): Promise<T> {
    const started = Date.now();
    try {
      return await work();
    } finally {
      this.timings[label] = (this.timings[label] ?? 0) + Date.now() - started;
    }
  }

  /**
   * Starts the window now, in the background, so that it is ready by the time the agent's first call
   * comes (the model takes a few seconds to write it). Not for the user's own Chrome: that would ask
   * the user to Allow before anything was asked of browse. A failure is said by the first call.
   */
  warm(): void {
    if (this.#options.attach !== undefined || this.#chrome !== null || this.#starting !== null) return;
    // A visible window would pop up before the agent asked for anything: start Chrome with no window
    // (the first call opens one). Headless, the tab is made ready too.
    this.#starting = this.#start(!this.#options.headless).catch(() => { this.#chrome?.close(); this.#chrome = null; this.#page = null; });
  }

  async #start(windowless = false): Promise<void> {
    if (this.#options.attach !== undefined) {
      // The user's own Chrome: browse opens its own tab and leaves the user's tabs alone.
      this.#chrome = await AttachedChrome.start(this.#options.attach);
      await this.#attach(await this.#chrome.newTab("about:blank"));
      return;
    }
    const chrome = await BrowseChrome.start({ chrome: this.#options.chrome, profile: this.#options.profile, headless: this.#options.headless, windowless });
    this.#chrome = chrome;
    if (this.#closed) { chrome.close(); this.#chrome = null; return; }
    try {
      const browser = await chrome.browser();
      await browser.send("Browser.setDownloadBehavior", { behavior: "deny", eventsEnabled: true });
      browser.on("Browser.downloadWillBegin", (params) => this.#notes.push(`a download of ${quote(String(params.suggestedFilename ?? params.url ?? "a file"))} was refused; downloads need the user's permission (they can download it in the window)`));
    } catch {
      // Older browsers: downloads are still reported by the page.
    }
    if (windowless) return;
    const tabs = await chrome.tabs();
    await this.#attach(tabs[0] ?? (await chrome.newTab("about:blank")));
  }

  async #ensure(): Promise<PageLink> {
    if (this.#starting !== null) {
      const starting = this.#starting;
      await this.#timed("chrome", () => starting);
      this.#starting = null;
    }
    if (this.#chrome === null) await this.#timed("chrome", () => this.#start());
    const chrome = this.#chrome!;
    if (this.#page === null || this.#page.closed) {
      const tabs = await chrome.tabs();
      await this.#attach(tabs.find((tab) => tab.id === this.#tab) ?? tabs[0] ?? (await chrome.newTab("about:blank")));
    }
    return this.#page!;
  }

  async #attach(target: Target): Promise<void> {
    this.#page?.close();
    const page = await this.#chrome!.page(target);
    this.#page = page;
    this.#tab = target.id;
    this.#requests.clear();
    await page.send("Page.enable");
    await page.send("Network.enable");
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: PAGE_SCRIPT });
    // In the user's own Chrome, downloads are refused in browse's tabs only, not in the whole browser:
    // Page.setDownloadBehavior (and Browser.setDownloadBehavior) would apply to the user's whole profile,
    // so each download that starts in this tab is cancelled as it begins instead.
    if (this.#chrome!.attached) {
      const browser = await this.#chrome!.browser();
      page.on("Page.downloadWillBegin", (params) => { void browser.send("Browser.cancelDownload", { guid: String(params.guid) }, 5000).catch(() => undefined); });
    }
    // Frames from other sites (a cookie banner, an embedded form) run apart; attach to each.
    this.#frames.clear();
    page.on("Target.attachedToTarget", (params, parent) => {
      const info = params.targetInfo as { type: string; targetId: string; url: string };
      const session = String(params.sessionId);
      if (info.type === "iframe" && parent === undefined) this.#frames.set(session, { session, id: info.targetId, url: info.url });
      void (async () => {
        if (info.type === "iframe") await page.send("Page.addScriptToEvaluateOnNewDocument", { source: PAGE_SCRIPT }, 5000, session).catch(() => undefined);
        await page.send("Runtime.runIfWaitingForDebugger", {}, 5000, session).catch(() => undefined);
      })();
    });
    page.on("Target.detachedFromTarget", (params) => { this.#frames.delete(String(params.sessionId)); });
    page.on("Target.targetInfoChanged", (params) => {
      const info = params.targetInfo as { targetId: string; url: string };
      for (const frame of this.#frames.values()) if (frame.id === info.targetId) frame.url = info.url;
    });
    await page.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }).catch(() => undefined);
    page.on("Page.javascriptDialogOpening", (params) => {
      const type = String(params.type);
      const message = String(params.message ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
      const accept = type === "alert" || this.#acceptNext;
      const promptText = type === "prompt" && accept && this.#acceptText !== null ? this.#acceptText : undefined;
      this.#acceptNext = false;
      this.#acceptText = null;
      void page.send("Page.handleJavaScriptDialog", { accept, ...(promptText !== undefined ? { promptText } : {}) }).catch(() => undefined);
      this.#notes.push(type === "alert" ? `the page showed an alert: ${quote(message)} (closed)` : `the page asked (${type}): ${quote(message)}; ${accept ? "accepted" : "cancelled. Add the step `accept` before the step that asks, to say yes"}`);
    });
    page.on("Page.downloadWillBegin", (params) => this.#notes.push(`a download of ${quote(String(params.suggestedFilename ?? "a file"))} was refused; downloads need the user's permission`));
    // What the console step and the requests step say: kept for the page as it is now.
    this.#console = [];
    this.#netLog.clear();
    await page.send("Runtime.enable").catch(() => undefined);
    await page.send("Log.enable").catch(() => undefined);
    const keep = (line: string): void => { this.#console.push(line.replace(/\s+/g, " ").slice(0, 300)); if (this.#console.length > 200) this.#console.shift(); };
    page.on("Runtime.consoleAPICalled", (params, frame) => {
      if (frame !== undefined) return;
      const args = (params.args as { value?: unknown; description?: string; type?: string }[] | undefined) ?? [];
      keep(`${String(params.type)}: ${args.map((arg) => (arg.value !== undefined ? (typeof arg.value === "string" ? arg.value : JSON.stringify(arg.value)) : arg.description ?? arg.type ?? "")).join(" ")}`);
    });
    page.on("Runtime.exceptionThrown", (params, frame) => {
      if (frame !== undefined) return;
      const details = params.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
      keep(`error: ${(details?.exception?.description ?? details?.text ?? "an error").split("\n")[0]}`);
    });
    page.on("Log.entryAdded", (params, frame) => {
      if (frame !== undefined) return;
      const entry = params.entry as { level?: string; text?: string; url?: string } | undefined;
      if (entry !== undefined) keep(`${entry.level ?? "log"}: ${entry.text ?? ""}${entry.url !== undefined ? ` (${entry.url})` : ""}`);
    });
    page.on("Page.frameNavigated", (params, frame) => {
      const navigated = params.frame as { parentId?: string } | undefined;
      if (frame === undefined && navigated?.parentId === undefined) { this.#console = []; for (const [id, request] of this.#netLog) if (request.type !== "Document") this.#netLog.delete(id); }
    });
    page.on("Network.responseReceived", (params, frame) => {
      if (frame !== undefined) return;
      const request = this.#netLog.get(String(params.requestId));
      if (request !== undefined) request.status = String((params.response as { status?: number } | undefined)?.status ?? "?");
    });
    page.on("Network.loadingFailed", (params, frame) => {
      if (frame !== undefined) return;
      const request = this.#netLog.get(String(params.requestId));
      if (request !== undefined) request.status = `failed (${String(params.errorText ?? "")})`;
    });
    page.on("Network.requestWillBeSent", (params, frame) => {
      if (frame !== undefined) return;
      const asked = params.request as { method?: string; url?: string } | undefined;
      const kind = String(params.type);
      if (/^(Document|XHR|Fetch|Other)$/.test(kind) && asked?.url !== undefined && !asked.url.startsWith("data:")) {
        // A new page: only its own requests from here on.
        if (kind === "Document" && params.frameId === params.loaderId) this.#netLog.clear();
        this.#netLog.set(String(params.requestId), { method: asked.method ?? "GET", url: asked.url, type: kind, status: "pending" });
        if (this.#netLog.size > 200) this.#netLog.delete(this.#netLog.keys().next().value!);
      }
    });
    page.on("Network.requestWillBeSent", (params) => {
      const type = String(params.type);
      if (/^(Document|XHR|Fetch|Script|Stylesheet)$/.test(type)) this.#requests.set(String(params.requestId), { at: Date.now(), early: type === "Script" || type === "Stylesheet" });
    });
    const done = (params: Record<string, unknown>): void => { this.#requests.delete(String(params.requestId)); };
    page.on("Network.loadingFinished", done);
    page.on("Network.loadingFailed", done);
    if (!this.#options.headless) await page.send("Page.bringToFront").catch(() => undefined);
  }

  /** Runs a call on the page script, installing it when the document is new. */
  async #call<T>(expression: string, timeout = 15000): Promise<T> {
    const page = await this.#ensure();
    let last: unknown = null;
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        return await page.evaluate<T>(`${PAGE_SCRIPT}; (() => { const K = window.__kadamBrowse; return ${expression}; })()`, timeout);
      } catch (error) {
        last = error;
        // Between documents: try again in a moment.
        if (!/context|navigat|destroyed|Cannot find/i.test(String(error))) throw error;
        await sleep(150);
      }
    }
    throw last instanceof Error ? last : new Error(String(last));
  }

  /** Runs a call on the page script inside a frame from another site. */
  async #frameCall<T>(frame: Frame, expression: string): Promise<T> {
    let scope = "";
    try { scope = `${new URL(frame.url).origin}|`; } catch { /* about:blank */ }
    return this.#page!.evaluate<T>(`${PAGE_SCRIPT}; (() => { const K = window.__kadamBrowse; K.scope = ${JSON.stringify(scope)}; return ${expression}; })()`, 5000, frame.session);
  }

  /** The frames from other sites worth using: shown, not too small, not ads or human checks. */
  async #usableFrames(): Promise<{ frame: Frame; box: Box }[]> {
    const page = this.#page;
    if (page === null || this.#frames.size === 0) return [];
    const out: { frame: Frame; box: Box }[] = [];
    for (const frame of this.#frames.values()) {
      if (!/^https?:/.test(frame.url) || FRAME_SKIP.test(frame.url) || out.length >= 4) continue;
      try {
        const owner = await page.send("DOM.getFrameOwner", { frameId: frame.id }, 3000);
        const node = await page.send("DOM.resolveNode", { backendNodeId: owner.backendNodeId }, 3000);
        const objectId = (node.object as { objectId: string }).objectId;
        const result = await page.send("Runtime.callFunctionOn", { objectId, returnByValue: true, functionDeclaration: FRAME_BOX }, 3000);
        const box = (result.result as { value: Box & { shown: boolean } }).value;
        if (box.shown && box.width * box.height >= 10000) out.push({ frame, box });
      } catch { /* gone, or inside another frame from another site */ }
    }
    return out;
  }

  /**
   * A call about one handle: on the page, and when the page does not know it, in
   * each frame from another site. The frame's box comes with it, for clicks.
   */
  async #callFor<T>(handle: string, expression: string, missing: (value: T) => boolean): Promise<{ value: T; box: Box | null }> {
    const value = await this.#call<T>(expression);
    if (!missing(value)) return { value, box: null };
    for (const { frame, box } of await this.#usableFrames()) {
      try {
        const inner = await this.#frameCall<T>(frame, expression);
        if (!missing(inner)) return { value: inner, box };
      } catch { /* the frame went away */ }
    }
    return { value, box: null };
  }

  /** Waits until the page has loaded and stopped changing for a moment (at most `max` ms). */
  /**
   * Waits until the page is loaded and stops changing. True when it went quiet;
   * false when it is loaded but keeps changing by itself (a clock, a feed), or time ran out.
   */
  async #settle(max: number): Promise<boolean> {
    return this.#timed("settle", () => this.#settleNow(max));
  }

  async #settleNow(max: number): Promise<boolean> {
    const page = await this.#ensure();
    const started = Date.now();
    let last = -2;
    /** Since when the page has been ready (parsed, nothing it needs still coming), and unchanged. */
    let readySince = 0;
    let quietSince = started;
    const quiet = this.#between ? QUIET_BETWEEN_MS : QUIET_MS;
    while (Date.now() - started < max) {
      await sleep(30);
      let state: [string, number];
      try {
        state = await page.evaluate<[string, number]>("[document.readyState, window.__kadamBrowse ? window.__kadamBrowse.mutations : -1]", 3000);
      } catch {
        readySince = 0;
        continue;
      }
      const now = Date.now();
      // The page's text is there once its document is parsed and its scripts and styles have come;
      // pictures and fonts still loading do not change what it says, so "complete" is not awaited.
      const loading = state[0] !== "complete";
      const busy = [...this.#requests.values()].some((request) => now - request.at < 3000 && (loading || !request.early));
      if (state[0] !== "loading" && !busy && state[1] !== -1) {
        if (readySince === 0) readySince = now;
        if (state[1] !== last) quietSince = now;
        // Unchanged for a moment: settled.
        if (now - quietSince >= quiet) return true;
        // Ready, yet changing for 1.5 seconds: it changes by itself (a clock, a feed).
        if (now - readySince >= 1500) return false;
      } else {
        readySince = 0;
        if (state[1] !== last) quietSince = now;
      }
      last = state[1];
    }
    return false;
  }


  /** On a page that keeps changing: two looks apart, and the text that changed between them is "live". */
  async #learnLive(): Promise<void> {
    const first = await this.#snapshot();
    // Learned per document: another page starts afresh.
    if (first.doc !== this.#liveDoc) { this.#live.clear(); this.#liveDoc = first.doc; }
    await sleep(700);
    const second = await this.#snapshot();
    if (!isNewPage(first, second)) for (const changed of changedTemplates(first, second)) this.#live.add(changed);
  }

  async #snapshot(): Promise<Snapshot> {
    return this.#timed("snapshot", () => this.#snapshotNow());
  }

  async #snapshotNow(): Promise<Snapshot> {
    const result = await this.#call<{ state: HandleState; snapshot: Snapshot }>(`K.observe(${JSON.stringify(this.#state)})`);
    this.#state = result.state;
    const snapshot = result.snapshot;
    // Things in frames from other sites are part of the page the agent sees.
    for (const { frame } of await this.#usableFrames()) {
      try {
        const inner = await this.#frameCall<{ state: HandleState; snapshot: Snapshot }>(frame, `K.observe(${JSON.stringify(this.#state)})`);
        this.#state = inner.state;
        Object.assign(snapshot.things, inner.snapshot.things);
        (snapshot.blocks as string[]).push(...inner.snapshot.blocks);
        (snapshot.alerts as string[]).push(...inner.snapshot.alerts);
      } catch { /* the frame went away */ }
    }
    return snapshot;
  }

  /** The outline: short on the first look; `full` lists everything; `only` one part. */
  async #outline(only?: string, full = false): Promise<string[]> {
    return this.#timed("outline", () => this.#outlineNow(only, full));
  }

  async #outlineNow(only?: string, full = false): Promise<string[]> {
    const max = only !== undefined ? 400 : full ? this.#options.maxLines ?? 120 : 40;
    const result = await this.#call<{ state: HandleState; lines: string[]; captcha: boolean }>(`K.outline(${JSON.stringify(this.#state)}, ${max}, ${JSON.stringify(only ?? null)}, ${full})`);
    this.#state = result.state;
    const head = await this.#call<{ url: string; title: string }>("({ url: location.href, title: document.title })");
    const lines = [...result.lines];
    for (const { frame } of await this.#usableFrames()) {
      let origin = "";
      try { origin = new URL(frame.url).origin; } catch { continue; }
      const at = lines.findIndex((line) => line.startsWith("frame") && line.includes(` open ${origin}`));
      if (at === -1) continue;
      try {
        const inner = await this.#frameCall<{ state: HandleState; line: string; text: string }>(frame, `K.frameItems(${JSON.stringify(this.#state)}, ${only !== undefined || full ? 40 : 8})`);
        this.#state = inner.state;
        const title = /^frame( "[^"]*")?/.exec(lines[at]!)?.[1] ?? "";
        lines[at] = `frame${title} from ${new URL(frame.url).host}: ${inner.line !== "" ? inner.line : quote(inner.text)}`;
      } catch { /* the frame went away */ }
    }
    return [`page ${quote(head.title)} ${head.url}`, ...(result.captcha ? [CAPTCHA] : []), ...lines];
  }

  #intro(): string[] {
    if (this.#introduced || this.#chrome === null) return [];
    this.#introduced = true;
    if (this.#chrome.attached) return [`browser: your own Chrome; browse works in its own tab and uses another tab of yours only when you name it (tab "words"). It never types passwords or payment details.`];
    if (this.#options.headless) return [];
    return [`browser: a Chrome window with the Kadam profile at ${this.#chrome.profile}; sign in to sites there yourself (browse never types passwords). Delete that folder to forget every sign-in.`];
  }

  /** `browse_open`: loads the page (or, with no URL, outlines the open one). */
  async open(given?: string): Promise<string[]> {
    const page = await this.#ensure();
    let missing: string[] = [];
    if (given !== undefined && given.trim() !== "") {
      const url = normalizeUrl(given);
      if (url === null) return [`cannot open ${quote(given)}: only http, https and file addresses`];
      const result = await page.send("Page.navigate", { url }, 30000);
      if (typeof result.errorText === "string" && result.errorText !== "") return [`cannot open ${url}: ${result.errorText}`];
      const from = this.#last?.url ?? "";
      if (!(await this.#settle(12000))) await this.#learnLive();
      missing = this.#missing({ url, from, request: String(result.loaderId ?? "") });
    }
    const lines = [...this.#intro(), ...missing, ...(await this.#outline())];
    // What the caller has now seen: handles from here on are not guesses.
    this.#last = await this.#snapshot();
    return [...lines, ...this.#takeNotes()];
  }

  /** Says plainly when the server had no page for an address opened by name; on the same site it was likely a guess. */
  #missing(asked: { url: string; from: string; request: string }): string[] {
    const status = Number(this.#netLog.get(asked.request)?.status);
    if (!(status >= 400)) return [];
    const gone = status === 404 || status === 410;
    let guessed = false;
    try { guessed = gone && new URL(asked.url).origin === new URL(asked.from).origin && /^http/.test(asked.from); } catch { /* no page before */ }
    return [`${gone ? "no page at" : "the server refused"} ${asked.url}: it answered ${status}${guessed ? "; this site has no such address, so use its links and buttons (back returns to the page before)" : ""}`];
  }

  #takeNotes(): string[] {
    const notes = [...new Set(this.#notes)];
    this.#notes = [];
    return notes;
  }

  /** `browse_do`: runs the steps; each answers with what changed. `afterStep` is for the benchmark. */
  async run(text: string, afterStep?: (step: string) => Promise<void>): Promise<{ lines: string[]; failed: boolean; images: Picture[] }> {
    this.timings = {};
    await this.#ensure();
    const steps = splitSteps(text);
    const images: Picture[] = [];
    if (steps.length === 0) return { lines: ["no steps; for example: open example.com; click b3; type f1 \"words\"; press Enter"], failed: true, images };
    if (this.#options.blocks === true && isPlan(text)) return this.#plan(text, images);
    const lines: string[] = [...this.#intro()];
    const run = await this.#begin();
    let failed = false;
    let again: string | null = null;
    for (const [index, step] of steps.entries()) {
      // The step is said before its answer when there are several (an open step's answer says where it is).
      if (steps.length > 1) lines.push(...echo(step));
      const before = run.current;
      const said = await this.#one(step, run, index === 0, index === steps.length - 1, images);
      if (this.#options.blocks === true && !said.some((line) => FAILED.test(line))) again = this.#clickedAgain(step, before, said) ?? again;
      lines.push(...said);
      if (said.some((line) => FAILED.test(line))) {
        failed = true;
        if (index < steps.length - 1) lines.push(`(stopped: ${steps.length - index - 1} later ${steps.length - index - 1 === 1 ? "step was" : "steps were"} not run)`);
        break;
      }
      if (afterStep !== undefined) await afterStep(step);
    }
    this.#between = false;
    if (run.moved && !failed) lines.push(...(await this.#arrived(lines)));
    if (this.#options.blocks === true && !failed && !run.current.captcha) {
      const hint = again ?? (await this.#alike(run.current.url));
      if (hint !== null) lines.push(hint);
    }
    this.#last = run.current;
    return { lines: lines.map((line) => this.mask(line)), failed, images };
  }

  /** The button or link the last acting step clicked, by its words. */
  #clicked: string | null = null;
  /** Hints already said, so each is said once. */
  readonly #hinted = new Set<string>();

  #once(key: string, hint: string): string | null {
    if (this.#hinted.has(key)) return null;
    this.#hinted.add(key);
    return hint;
  }

  /** A hint when this step clicks what the step before it clicked (looking and waiting in between aside), and the page answers. */
  #clickedAgain(step: string, before: Snapshot, said: readonly string[]): string | null {
    const words = splitWords(step);
    const verb = words[0]?.text.toLowerCase() ?? "";
    if (/^(wait|read|find|outline|look|scroll|tabs|console|requests)$/.test(verb)) return null;
    const word = words.length === 2 && verb === "click" ? words[1]! : undefined;
    const name = word === undefined ? null : word.quoted ? word.text : /^[blt]\d+$/.test(word.text) ? before.things[word.text]?.n ?? null : null;
    const same = name !== null && name === this.#clicked;
    this.#clicked = name;
    if (!same || !hintable(name) || said.includes("nothing changed")) return null;
    return this.#once(`again ${name}`, repeatHint(name));
  }

  /** A hint when four or more rows of this page have the same button. */
  async #alike(url: string): Promise<string | null> {
    const found = await this.#call<{ name: string; rows: number } | null>("K.rowsAlike()").catch(() => null);
    if (found === null || !hintable(found.name)) return null;
    return this.#once(`rows ${url.split(/[?#]/)[0]} ${found.name}`, rowsHint(found.name, found.rows));
  }

  async #begin(): Promise<Running> {
    this.#appeared = [];
    const run: Running = { current: await this.#snapshot(), moved: false };
    this.#known = new Set(Object.keys(this.#last?.things ?? {}));
    return run;
  }

  /** The outline of a page the steps reached, to follow their answers. */
  async #arrived(lines: readonly string[]): Promise<string[]> {
    const outline = await this.#outline();
    // "now at URL" already said where; the outline's own first line would say it again.
    const at = [...lines].reverse().find((line) => line.startsWith("now at "));
    const url = /^page .* (\S+)$/.exec(outline[0] ?? "")?.[1];
    return at !== undefined && url !== undefined && at.includes(url) ? outline.slice(1) : outline;
  }

  /** One step of a call: what to answer for it; `run` follows the page. */
  async #one(step: string, run: Running, first: boolean, last: boolean, images: Picture[]): Promise<string[]> {
    const lines: string[] = [];
    this.#between = !last;
    const earlier = first ? this.#last : run.current;
    if (earlier !== null) {
      // Changes the page made by itself since the last step are said apart, not as this step's,
      // and text that changes by itself (a clock, a counter) is left out from then on.
      const fresh = first ? run.current : await this.#snapshot();
      if (!isNewPage(earlier, fresh)) {
        const meanwhile = describeChange(earlier, fresh, this.#live);
        for (const changed of changedTemplates(earlier, fresh)) this.#live.add(changed);
        if (meanwhile[0] !== "nothing changed") lines.push(`(changed since the last step: ${meanwhile.slice(0, 2).join("; ")}${meanwhile.length > 2 ? "; …" : ""})`);
      }
      run.current = fresh;
    }
    const current = run.current;
    let said: string[];
    let after: Snapshot;
    if (/^(open|new tab)\b/i.test(step)) this.#known = new Set();
    this.#now = current;
    try {
      const result = await this.#step(step, current);
      said = result.lines;
      after = result.after ?? current;
      if (result.moved) run.moved = true;
      // Reading, finding or looking at the new page answers instead of its outline.
      if (result.shown) run.moved = false;
      if (result.image !== undefined) images.push(result.image);
    } catch (error) {
      said = [`failed: ${error instanceof Error ? error.message : String(error)}`];
      after = current;
    }
    lines.push(...said);
    // What this step made appear, for a read later in the same call.
    this.#appeared = isNewPage(current, after) ? [] : Object.keys(after.things).filter((handle) => current.things[handle] === undefined);
    run.current = after;
    return lines;
  }

  /** D-63: a call with blocks, run here; every step's rules hold, and more for clicks. */
  async #plan(text: string, images: Picture[]): Promise<{ lines: string[]; failed: boolean; images: Picture[] }> {
    const plan = parsePlan(text);
    if (!Array.isArray(plan)) return { lines: [plan.error], failed: true, images };
    const intro = this.#intro();
    const run = await this.#begin();
    let first = true;
    const state = (): string => JSON.stringify(this.#state);
    const here = (): Promise<string> => this.#call<string>("location.href");
    const host: PlanHost = {
      step: async (line, last, guard) => {
        this.#guard = guard;
        try {
          const said = await this.#one(line, run, first, last, images);
          first = false;
          const failed = said.find((one) => FAILED.test(one)) ?? null;
          return { lines: [...echo(line), ...said], failed, captcha: run.current.captcha, url: await here() };
        } finally {
          this.#guard = null;
        }
      },
      url: here,
      says: (words) => this.#call<boolean>(`K.says(${JSON.stringify(words)})`),
      match: async (words) => {
        const handles = await this.#call<string[]>(`K.match(${state()}, ${JSON.stringify(words)}, false)`);
        const now = await this.#snapshot();
        return handles.flatMap((handle) => {
          const thing = now.things[handle];
          return thing === undefined ? [] : [{ handle, name: thing.n, value: thing.v ?? "", states: thing.s ?? "" }];
        });
      },
      line: (words) => this.#call<string | null>(`K.line(${JSON.stringify(words)})`),
      rows: (words) => this.#call<Row[]>(`K.holdRows(${JSON.stringify(words)})`),
      row: async (index, row, name) => {
        const found = await this.#call<{ text: string; things: { handle: string; name: string }[]; state: HandleState | null } | null>(`K.heldRow(${state()}, ${index}, ${JSON.stringify(row)}, ${JSON.stringify(name)})`);
        if (found === null) return null;
        if (found.state !== null) this.#state = found.state;
        if (found.things.length > 0) {
          // The plan named these by their words, inside this row: their handles are not guesses.
          for (const thing of found.things) this.#known.add(thing.handle);
          run.current = await this.#snapshot();
        }
        return found;
      },
      signature: async () => {
        const now = await this.#snapshot();
        return JSON.stringify([now.url, now.blocks.filter((block) => !this.#live.has(template(block))), now.things, now.y]);
      },
      look: () => this.#outline(),
      mask: (line) => this.mask(line),
    };
    const result = await runPlan(plan, host);
    this.#between = false;
    const lines = [...intro, ...result.lines];
    // A plan that answers step by step ends like any call; one that returns says only that.
    if (!result.failed && run.moved && !hasReturn(plan)) lines.push(...(await this.#arrived(lines)).map((line) => this.mask(line)));
    this.#last = await this.#snapshot();
    return { lines, failed: result.failed, images };
  }

  /** D-63: asked before a step of a plan clicks something or presses Enter; says why not. */
  #guard: ((click: ClickTarget) => string | null) | null = null;

  /** The plan's answer for a click on this handle, by the thing's name as it is now. */
  async #refused(handle: string): Promise<string | null> {
    if (this.#guard === null) return null;
    const thing = this.#now?.things[handle] ?? (await this.#snapshot()).things[handle];
    return this.#guard({ handle, name: thing?.n ?? "" });
  }

  /** Handles the last step of this call made appear (read then reads the part around them). */
  #appeared: string[] = [];

  /** D-61: test secrets typed this session, never repeated in an answer or a trace. */
  readonly #secrets = new Set<string>();

  /** The text with every test secret typed this session replaced by •••. */
  mask(text: string): string {
    let out = text;
    for (const secret of this.#secrets) {
      out = out.split(secret).join("•••");
      // A step's echo cut at 60 characters can end in the start of a secret.
      for (let cut = secret.length - 1; cut >= 3; cut--) if (out.endsWith(secret.slice(0, cut) + "...")) { out = out.slice(0, -(cut + 3)) + "•••..."; break; }
    }
    return out;
  }

  /** A handle, or the one thing the words name; `near` picks among several by where each is ("in", "under"). */
  async #handle(word: Word | undefined, verb: string, near?: string): Promise<string | { error: string }> {
    if (word === undefined) return { error: `${verb} needs a handle like b3, or the words in quotes, like ${verb} "Sign in"` };
    if (!word.quoted && /^[a-z]\d+$/.test(word.text)) return this.#guessed(word.text, verb) ?? word.text;
    if (!word.quoted) return { error: `${verb} needs a handle like b3, or words in quotes: ${verb} "${word.text}"` };
    // A handle in quotes ("s4") is still the handle.
    if (/^[a-z]\d+$/.test(word.text) && this.#now?.things[word.text] !== undefined) return word.text;
    let handles = await this.#call<string[]>(`K.match(${JSON.stringify(this.#state)}, ${JSON.stringify(word.text)}, false)`);
    // "Cart (2)": a button named "Cart" that shows a count beside it.
    const bare = word.text.replace(/\s*\(\d+\)\s*$/, "");
    if (handles.length === 0 && bare !== word.text && bare !== "") handles = await this.#call<string[]>(`K.match(${JSON.stringify(this.#state)}, ${JSON.stringify(bare)}, false)`);
    if (handles.length === 0) {
      for (const { frame } of await this.#usableFrames()) {
        try { handles = await this.#frameCall<string[]>(frame, `K.match(${JSON.stringify(this.#state)}, ${JSON.stringify(word.text)}, false)`); } catch { continue; }
        if (handles.length > 0) break;
      }
    }
    if (handles.length === 1) return handles[0]!;
    // Several links to one address are one choice.
    if (handles.length > 1 && (await this.#call<boolean>(`K.sameLink(${JSON.stringify(handles)})`))) return handles[0]!;
    if (handles.length === 0) return { error: `nothing here says ${quote(word.text)}; find with fewer words, or outline` };
    // type "Search" with a Search button beside the box: only the field can take text.
    const kind = verb === "type" ? /^f/ : verb === "select" ? /^[sf]/ : verb === "check" || verb === "uncheck" ? /^c/ : null;
    if (kind !== null && near === undefined) {
      const fitting = handles.filter((handle) => kind.test(handle));
      if (fitting.length === 1) return fitting[0]!;
    }
    const places = await this.#call<string[]>(`K.places(${JSON.stringify(this.#state)}, ${JSON.stringify(word.text)})`);
    if (near !== undefined) {
      const want = near.toLowerCase();
      const picked = places.filter((place) => place.slice(place.indexOf(" ") + 1).toLowerCase().includes(want));
      if (picked.length === 1) return picked[0]!.split(" ")[0]!;
      if (picked.length === 0) return { error: `nothing that says ${quote(word.text)} is near ${quote(near)}: ${places.slice(0, 6).join(", ")}; use a handle` };
    }
    return { error: `several things say ${quote(word.text)}: ${places.slice(0, 6).join(", ")}${places.length > 6 ? ` +${places.length - 6} more` : ""}; use a handle, or ${verb} ${quote(word.text)} in "words"` };
  }

  /** A handle first given out in this same call, when several things of its kind are here, is a guess: say which there are. */
  #guessed(handle: string, verb: string): { error: string } | null {
    const things = this.#now?.things ?? {};
    if (this.#known.has(handle) || things[handle] === undefined) return null;
    const same = Object.keys(things).filter((other) => other[0] === handle[0]);
    if (same.length <= 1) return null;
    const list = same.slice(0, 6).map((other) => token(other, things[other]!)).join(", ");
    return { error: `several things are ${handle[0]}…, and ${handle} was not shown before this call: ${list}${same.length > 6 ? ` +${same.length - 6} more` : ""}; ${verb} one of these, or ${verb} "words"` };
  }

  async #point(handle: string, verb: string): Promise<{ x: number; y: number } | string> {
    const found = await this.#callFor<{ x: number; y: number } | string>(handle, `K.point(${JSON.stringify(handle)})`, (value) => value === "gone");
    const at = typeof found.value === "string" || found.box === null ? found.value : { x: found.value.x + found.box.x, y: found.value.y + found.box.y };
    if (at === "gone") return `${handle} is not on this page; outline shows what is`;
    if (typeof at === "string") return `cannot ${verb} ${handle}: ${at}`;
    return at;
  }

  async #mouse(at: { x: number; y: number }, click: boolean, how: { button?: "left" | "right"; count?: number } = {}): Promise<void> {
    const page = this.#page!;
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
    if (!click) return;
    const button = how.button ?? "left";
    for (let count = 1; count <= (how.count ?? 1); count++) {
      await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button, clickCount: count });
      await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: at.y, button, clickCount: count });
    }
  }

  /** Drags from one place to another: mouse moves for pages that follow the mouse, and the drag events for native drag and drop. */
  async #drag(from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
    const page = this.#page!;
    let data: unknown = null;
    const off = page.on("Input.dragIntercepted", (params) => { data = params.data; });
    await page.send("Input.setInterceptDrags", { enabled: true }).catch(() => undefined);
    try {
      await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x, y: from.y });
      await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x: from.x, y: from.y, button: "left", clickCount: 1 });
      for (let part = 1; part <= 8; part++) {
        const x = from.x + ((to.x - from.x) * part) / 8;
        const y = from.y + ((to.y - from.y) * part) / 8;
        await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left", buttons: 1 });
        await sleep(15);
      }
      if (data !== null) {
        for (const type of ["dragEnter", "dragOver", "drop"]) await page.send("Input.dispatchDragEvent", { type, x: to.x, y: to.y, data });
      }
      await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: to.x, y: to.y, button: "left", clickCount: 1 });
    } finally {
      await page.send("Input.setInterceptDrags", { enabled: false }).catch(() => undefined);
      off();
    }
  }

  async #key(name: string): Promise<string | null> {
    const parts = name.split("+");
    const main = parts.pop()!;
    let modifiers = 0;
    for (const part of parts) {
      const bit = MODIFIERS[part.toLowerCase()];
      if (bit === undefined) return `unknown key ${quote(part)}`;
      modifiers |= bit;
    }
    const known = KEYS[main.toLowerCase()];
    const page = this.#page!;
    if (known !== undefined) {
      await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: known.key, code: known.code, windowsVirtualKeyCode: known.keyCode, modifiers, ...(known.text !== undefined && (modifiers & 6) === 0 ? { text: known.text } : {}) });
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: known.key, code: known.code, windowsVirtualKeyCode: known.keyCode, modifiers });
      return null;
    }
    if ([...main].length === 1) {
      const upper = main.toUpperCase();
      const code = /[a-z]/i.test(main) ? `Key${upper}` : /\d/.test(main) ? `Digit${main}` : "";
      const typed = (modifiers & 6) === 0 ? { text: modifiers & 8 ? upper : main } : {};
      await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: main, code, windowsVirtualKeyCode: upper.charCodeAt(0), modifiers, ...typed });
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: main, code, windowsVirtualKeyCode: upper.charCodeAt(0), modifiers });
      return null;
    }
    return `unknown key ${quote(main)}; keys: Enter, Tab, Escape, Space, Backspace, Delete, arrows, Home, End, PageUp, PageDown, a letter, with Shift+, Control+, Alt+, Meta+`;
  }

  /** Steps that look at the page without changing it: read, find, look, outline, tabs. */
  async #view(verb: string, words: Word[], line: string, before: Snapshot): Promise<StepResult | null> {
    const rest = words.slice(1);
    switch (verb) {
      case "read": {
        let from: number | undefined;
        let handles = false;
        const parts = [...rest];
        const at = parts.findIndex((word) => !word.quoted && word.text === "from");
        if (at !== -1) { from = Number(parts[at + 1]?.text); parts.splice(at, 2); }
        if (parts.length > 0 && !parts.at(-1)!.quoted && parts.at(-1)!.text === "handles") { handles = true; parts.pop(); }
        const target = parts.length === 0 ? undefined
          : parts.length > 1 && !parts[0]!.quoted ? `${parts[0]!.text} ${quote(parts.slice(1).map((word) => word.text).join(" "))}`
          : parts[0]!.text;
        const options: { handles?: boolean; from?: number } = {};
        if (handles) options.handles = true;
        if (from !== undefined && Number.isFinite(from)) options.from = from;
        // read right after a step of the same call that made things appear: the part around them (a cart drawer, a new form), not the whole main part.
        if (target === undefined && from === undefined && this.#appeared.length > 0) {
          const around = await this.read(`@${this.#appeared.join(",")}`, options);
          if (!around[0]!.startsWith("nothing here")) return { lines: around, after: await this.#snapshot(), shown: true };
        }
        return { lines: await this.read(target, options), after: await this.#snapshot(), shown: true };
      }
      case "find": {
        const wanted = rest.map((word) => word.text).join(" ");
        if (wanted === "") return { lines: ["find needs words: find \"Sign in\""] };
        return { lines: await this.find(wanted), after: before, shown: true };
      }
      case "look": {
        const picture = await this.look(rest[0]?.text);
        if (typeof picture === "string") return { lines: [picture] };
        if (rest[0] === undefined) {
          const width = await this.#call<number>("innerWidth");
          this.#lookScale = picture.width / Math.max(1, width);
          return { lines: [`a picture of the window, ${picture.width} by ${picture.height}px; click at x y uses its pixels`], after: before, image: picture, shown: true };
        }
        return { lines: [`a picture of ${rest[0].text}, ${picture.width} by ${picture.height}px`], after: before, image: picture, shown: true };
      }
      case "outline": {
        if (rest.length > 0) return { lines: await this.read(rest.map((word) => (word.quoted ? quote(word.text) : word.text)).join(" ")), after: before, shown: true };
        return { lines: await this.#outline(undefined, true), after: await this.#snapshot(), shown: true };
      }
      case "tabs":
        return { lines: await this.tabs(), after: before };
      case "console": {
        // Errors first: they are what a check of the page is usually after.
        const errors = this.#console.filter((line) => /^(error|assert)/.test(line));
        const shown = [...errors.slice(-15), ...this.#console.filter((line) => !/^(error|assert)/.test(line)).slice(-(20 - Math.min(errors.length, 15)))];
        return { lines: shown.length === 0 ? ["the console is empty"] : [`console (${this.#console.length}${this.#console.length > shown.length ? `, the last ${shown.length}` : ""}):`, ...shown], after: before, shown: true };
      }
      case "requests": {
        const all = [...this.#netLog.values()];
        const shown = all.slice(-30).map((request) => `${request.method} ${request.url.length > 120 ? request.url.slice(0, 117) + "..." : request.url} -> ${request.status}`);
        return { lines: shown.length === 0 ? ["no requests since the page loaded"] : [`requests (${all.length}${all.length > 30 ? ", the last 30" : ""}; pictures, scripts and styles left out):`, ...shown], after: before, shown: true };
      }
      case "tab": {
        if (rest[0]?.quoted === true) return { lines: await this.tabs({ adopt: rest[0].text }), after: await this.#snapshot(), shown: true };
        const number = Number(rest[0]?.text);
        if (!Number.isInteger(number)) return { lines: ["tab needs a number from tabs: tab 2"] };
        const said = await this.tabs({ switchTo: number });
        return { lines: said, after: await this.#snapshot(), shown: true };
      }
      case "new":
      case "close": {
        if (rest[0]?.text !== "tab") return null;
        const said = verb === "new" ? await this.tabs({ open: rest[1]?.text ?? "about:blank" }) : await this.tabs({ close: Number(rest[1]?.text) });
        return { lines: said, after: await this.#snapshot(), shown: verb === "new" };
      }
      default:
        void line;
        return null;
    }
  }

  /** One step; `after` is the page afterwards, `moved` when it is another page. */
  async #step(line: string, before: Snapshot): Promise<StepResult> {
    let words = splitWords(line);
    let verb = (words[0]?.text ?? "").toLowerCase();
    // double click b3, right click "Row": a click with another count or button.
    let how: { button?: "left" | "right"; count?: number } = {};
    if ((verb === "double" || verb === "right") && words[1]?.text.toLowerCase() === "click" && !words[1].quoted) {
      how = verb === "double" ? { count: 2 } : { button: "right" };
      words = words.slice(1);
      verb = "click";
    }
    // type "Ada" into f1, select "Kenya" in "Country": the field named after the words.
    if ((verb === "type" || verb === "select") && words.length === 4 && words[1]!.quoted && !words[2]!.quoted && /^(in|into|on|for|as)$/i.test(words[2]!.text)) {
      words = [words[0]!, words[3]!, words[1]!];
    }
    // select "Quantity" in "Lumo Clip" "2", check "Gift wrap" under "Order 2": the field is picked by its row or heading.
    let near: string | undefined;
    // type "Quantity" "2" in "Lumo Clip": the row at the end.
    if (/^(type|select)$/.test(verb) && words.length === 5 && words[1]!.quoted && words[2]!.quoted && !words[3]!.quoted && /^(in|under|near)$/i.test(words[3]!.text) && words[4]!.quoted) {
      near = words[4]!.text;
      words = words.slice(0, 3);
    }
    if (/^(type|select|check|uncheck)$/.test(verb) && words[1]?.quoted && !words[2]?.quoted && /^(in|under|near)$/i.test(words[2]?.text ?? "") && words[3]?.quoted && (verb.endsWith("check") || words.length >= 5)) {
      near = words[3].text;
      words = [words[0]!, words[1], ...words.slice(4)];
    }
    const afterHover = this.#hovered;
    this.#hovered = verb === "hover";
    const page = this.#page!;
    const view = await this.#view(verb, words, line, before);
    if (view !== null) return view;
    const tabsBefore = new Set((await this.#chrome!.tabs()).map((tab) => tab.id));
    let prefix: string[] = [];
    let wait = 4000;
    /** An address this step opened, to say when the server had no page for it. */
    let asked: { url: string; from: string; request: string } | null = null;
    /** The thing this step named by its handle: the agent knows its name, so what changed on it is said by handle alone. */
    let target: string | null = null;
    /** The thing this step acted on, however it was named: the focus moving there goes without saying. */
    let acted: string | null = null;
    switch (verb) {
      case "click":
      case "hover": {
        // A place in the last picture of the window: for maps, canvases and games.
        if (words[1]?.text === "at" && !words[1].quoted) {
          const [x, y] = words.slice(2).map((word) => word.text).join(" ").split(/[\s,]+/).map(Number);
          if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) return { lines: [`${verb} at needs two numbers from the last look: ${verb} at 320 200`] };
          const refused = verb === "click" ? this.#guard?.({ handle: null, name: "" }) : null;
          if (refused) return { lines: [refused] };
          await this.#mouse({ x: x / this.#lookScale, y: y / this.#lookScale }, verb === "click");
          if (verb === "hover") wait = 1500;
          break;
        }
        // click the checkbox for "buy milk": a kind of thing, picked by the words of its row.
        const kind = !words[1]?.quoted && !/^[a-z]\d+$/.test(words[1]?.text ?? "") ? KINDS.exec(words.filter((word) => !word.quoted).map((word) => word.text).join(" "))?.[1]?.toLowerCase() : undefined;
        const row = words.find((word) => word.quoted);
        if (kind !== undefined && row !== undefined) {
          const letter = /box|toggle|radio/.test(kind) ? "c" : kind === "button" ? "b" : kind === "link" ? "l" : "f";
          const found = await this.#call<string[]>(`K.byRow(${JSON.stringify(this.#state)}, ${JSON.stringify(letter)}, ${JSON.stringify(row.text)})`);
          if (found.length !== 1) return { lines: [found.length === 0 ? `nothing here is a ${kind} in a row that says ${quote(row.text)}; outline shows what is` : `several things are a ${kind} in a row that says ${quote(row.text)}: ${found.slice(0, 6).join(", ")}; use a handle`] };
          const picked = found[0]!.split(" ")[0]!;
          const refused = verb === "click" ? await this.#refused(picked) : null;
          if (refused !== null) return { lines: [refused] };
          const at = await this.#point(picked, verb);
          if (typeof at === "string") return { lines: [at] };
          await this.#mouse(at, verb === "click", how);
          if (verb === "hover") wait = 1500;
          break;
        }
        // click "Copy" under "Example 2", click "Toggle Todo" in "buy milk"
        const near = /^(in|under|near)$/i.test(words[2]?.text ?? "") && words[3]?.quoted ? words[3].text : undefined;
        const handle = await this.#handle(words[1], verb, near);
        if (typeof handle !== "string") return { lines: [handle.error] };
        if (handle === words[1]?.text) target = handle;
        acted = handle;
        const refused = verb === "click" ? await this.#refused(handle) : null;
        if (refused !== null) return { lines: [refused] };
        let at = await this.#point(handle, verb);
        if (typeof at === "string") return { lines: [at] };
        if (afterHover && verb === "click") {
          // A menu opened by the last hover closes when the mouse leaves it and the page moves: aim again.
          await this.#page!.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
          await sleep(100);
          at = await this.#point(handle, verb);
          if (typeof at === "string") return { lines: [at] };
        }
        await this.#mouse(at, verb === "click", how);
        if (verb === "hover") wait = 1500;
        break;
      }
      case "type": {
        const quoted = words.slice(1).filter((word) => word.quoted);
        const field = words.length > 2 ? words[1] : undefined;
        const text = words.length > 2 ? words.slice(2).map((word) => word.text).join(" ") : quoted[0]?.text;
        if (text === undefined) return { lines: ["type needs a field and the words in quotes: type f1 \"words\""] };
        let handle: string | null = null;
        if (field !== undefined) {
          const found = await this.#handle(field, "type", near);
          if (typeof found !== "string") return { lines: [found.error] };
          handle = found;
          if (found === field.text) target = found;
          acted = found;
        }
        // D-61: test secrets only when asked for at launch, and only while the page itself is on a test site (checked at every type, so a redirect away is refused).
        const allow = this.#options.testSites === true && isTestSite(await this.#call<string>("location.href"));
        const ready = handle === null ? await this.#call<string>(`K.focusField(null, ${allow})`) : (await this.#callFor<string>(handle, `K.focusField(${JSON.stringify(handle)}, ${allow})`, (value) => value === "gone")).value;
        if (ready === "gone") return { lines: [handle === null ? "cannot type: no field here; outline shows what is" : `${handle} is not on this page; outline shows what is`] };
        if (ready === "select" && handle !== null) return this.#step(`select ${handle} "${text.replace(/"/g, "")}"`, before);
        if (ready.startsWith("sensitive: ") && text !== "") this.#secrets.add(text);
        if (ready.startsWith("sensitive: ")) return { lines: [`will not type into ${handle ?? "this field"}: it is ${ready.slice(11)}. Ask the user to fill it in the browser window themselves.`] };
        if (ready === "ok-secret" && text !== "") this.#secrets.add(text);
        if (ready !== "ok" && ready !== "ok-secret") return { lines: [`cannot type into ${handle ?? "this"}: ${ready === "not a field" ? "it is not a field" : ready}`] };
        if (text === "") await this.#key("Delete");
        else await page.send("Input.insertText", { text });
        // A chip or tag box that takes the text only on a key: say so ("Add a label, then press Enter").
        if (handle !== null) {
          const hint = (await this.#callFor<string>(handle, `K.keyHint(${JSON.stringify(handle)})`, () => false).catch(() => ({ value: "" }))).value;
          if (hint) this.#notes.push(`${handle} says: ${quote(hint)}`);
        }
        wait = 2500;
        break;
      }
      case "press": {
        const key = words[1]?.text;
        if (key === undefined) return { lines: ["press needs a key: press Enter"] };
        // In a plan, Enter or Space may press a button or send a form nobody named.
        if (this.#guard !== null && /(^|\+)(enter|return|space)$/i.test(key) && !(await this.#call<boolean>("K.inSearch()"))) {
          const refused = this.#guard({ handle: null, name: `press ${key}` });
          if (refused !== null) return { lines: [refused] };
        }
        const problem = await this.#key(key);
        if (problem !== null) return { lines: [`cannot press: ${problem}`] };
        break;
      }
      case "select": {
        const handle = await this.#handle(words[1], "select", near);
        if (typeof handle !== "string") return { lines: [handle.error] };
        if (handle === words[1]?.text) target = handle;
        acted = handle;
        const wanted = words[2]?.text;
        if (wanted === undefined) return { lines: [`select needs the option in quotes: select ${handle} "Option"`] };
        const chosen = (await this.#callFor<string>(handle, `K.choose(${JSON.stringify(handle)}, ${JSON.stringify(wanted)})`, (value) => value === "gone")).value;
        if (chosen === "gone") return { lines: [`${handle} is not on this page; outline shows what is`] };
        if (chosen === "custom") {
          // Not a native select: open it, then click the option. Both are clicks, so a plan is asked.
          const closed = await this.#refused(handle);
          if (closed !== null) return { lines: [closed] };
          const at = await this.#point(handle, "select");
          if (typeof at === "string") return { lines: [at] };
          await this.#mouse(at, true);
          await this.#settle(1500);
          const options = await this.#call<string[]>(`K.match(${JSON.stringify(this.#state)}, ${JSON.stringify(wanted)}, false)`);
          const option = options.find((candidate) => /^[om]/.test(candidate)) ?? options.find((candidate) => candidate !== handle);
          if (option === undefined) return { lines: [`no option ${quote(wanted)} appeared after opening ${handle}`], after: await this.#snapshot() };
          this.#now = await this.#snapshot();
          const barred = await this.#refused(option);
          if (barred !== null) return { lines: [barred], after: this.#now };
          const spot = await this.#point(option, "select");
          if (typeof spot === "string") return { lines: [spot] };
          await this.#mouse(spot, true);
        } else if (chosen !== "ok") return { lines: [chosen] };
        break;
      }
      case "scroll": {
        const where = (words[1]?.text ?? "down").toLowerCase();
        if (!/^(down|up|top|bottom|[a-z]\d+)$/.test(where)) return { lines: ["scroll takes down, up, top, bottom or a handle"] };
        const position = await this.#call<{ y: number; height: number; view: number } | null>(`K.scroll(${JSON.stringify(where)})`);
        if (position === null) return { lines: [`${where} is not on this page; outline shows what is`] };
        prefix = [`scrolled to ${position.y} of ${position.height}px${position.y + position.view >= position.height - 2 ? " (the end)" : ""}`];
        wait = 2500;
        break;
      }
      case "back":
      case "forward": {
        const history = await page.send("Page.getNavigationHistory");
        const index = Number(history.currentIndex) + (verb === "back" ? -1 : 1);
        const entries = history.entries as { id: number }[];
        if (index < 0 || index >= entries.length) return { lines: [`there is no page to go ${verb} to`] };
        await page.send("Page.navigateToHistoryEntry", { entryId: entries[index]!.id });
        wait = 10000;
        break;
      }
      case "reload":
        await page.send("Page.reload");
        wait = 10000;
        break;
      case "open":
      case "go": {
        const url = normalizeUrl(words[1]?.text ?? "");
        if (url === null) return { lines: [`cannot open ${quote(words[1]?.text ?? "")}: only http, https and file addresses`] };
        const result = await this.#timed("navigate", () => page.send("Page.navigate", { url }, 30000));
        if (typeof result.errorText === "string" && result.errorText !== "") return { lines: [`cannot open ${url}: ${result.errorText}`] };
        // The server's answer for this page is read after it settles.
        asked = { url, from: before.url, request: String(result.loaderId ?? "") };
        wait = 12000;
        break;
      }
      case "wait": {
        if (words[1]?.text === "for" && words[2] !== undefined) {
          const want = words[2].text;
          // wait for "Loading" gone: until the words are no longer on the page.
          const gone = words[3]?.text.toLowerCase() === "gone" && !words[3].quoted;
          if (gone) {
            const began = Date.now();
            let still = true;
            while (Date.now() - began < 30000 && still) {
              still = await this.#call<boolean>(`K.says(${JSON.stringify(want)})`).catch(() => true);
              if (still) await sleep(100);
            }
            if (still) return { lines: [`${quote(want)} is still on the page after 30 seconds`] };
            prefix = [`the page no longer says ${quote(want)}`];
            wait = 1500;
            break;
          }
          let found = false;
          const limit = Number.isFinite(Number(words[3]?.text)) && Number(words[3]?.text) > 0 ? Math.min(Number(words[3]?.text), 60) * 1000 : 30000;
          // Slow sites (a server waking up) can take many seconds: one wait covers them, so the agent need not ask again.
          // Asked every 100 ms, so the words are seen soon after they come.
          const began = Date.now();
          while (Date.now() - began < limit && !found) {
            found = await this.#call<boolean>(`K.says(${JSON.stringify(want)})`).catch(() => false);
            if (!found) await sleep(100);
          }
          prefix = [found ? `the page says ${quote(want)}` : `cannot find ${quote(want)}: after ${limit / 1000} seconds nothing on the page says it`];
          if (!found) {
            // What the page says instead (an error, "Loading…", other words), so the agent can answer or change course.
            const now = await this.#call<{ text: string } | { error: string }>(`K.read(null, false, 0, 400)`).catch(() => null);
            const text = now !== null && "text" in now ? now.text.trim() : "";
            return { lines: text === "" ? prefix : [...prefix, "the page says now:", text] };
          }
          wait = 1500;
          break;
        }
        const seconds = Number(words[1]?.text);
        if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 30) return { lines: ["wait takes: wait for \"words\", or wait 2 (seconds, up to 30)"] };
        await sleep(seconds * 1000);
        wait = 500;
        break;
      }
      case "accept":
        this.#acceptNext = true;
        this.#acceptText = words[1]?.quoted === true ? words[1].text : null;
        return { lines: [this.#acceptText !== null ? `the next prompt box will be answered ${quote(this.#acceptText)}` : "the next confirm or prompt box will be accepted"], after: before };
      case "check":
      case "uncheck": {
        const handle = await this.#handle(words[1], verb, near);
        if (typeof handle !== "string") return { lines: [handle.error] };
        if (handle === words[1]?.text) target = handle;
        const state = (await this.#callFor<boolean | string>(handle, `K.checked(${JSON.stringify(handle)})`, (value) => value === "gone")).value;
        if (state === "gone") return { lines: [`${handle} is not on this page; outline shows what is`] };
        if (typeof state === "string") return { lines: [`cannot ${verb} ${handle}: it is ${state}`] };
        if (state === (verb === "check")) return { lines: [`${handle} is already ${verb === "check" ? "checked" : "unchecked"}`], after: before };
        const refused = await this.#refused(handle);
        if (refused !== null) return { lines: [refused] };
        const at = await this.#point(handle, verb);
        if (typeof at === "string") return { lines: [at] };
        await this.#mouse(at, true);
        break;
      }
      case "drag": {
        const barred = this.#guard?.({ handle: null, name: "drag" });
        if (barred) return { lines: [barred] };
        // drag b3 to b7, drag "Card" to "Done"
        const split = words.findIndex((word, at) => at > 1 && !word.quoted && word.text.toLowerCase() === "to");
        if (split === -1 || words[split + 1] === undefined) return { lines: ['drag needs two things: drag b3 to b7, or drag "Card" to "Done"'] };
        // A card is often plain text with no handle: then the words find it.
        const place = async (word: Word | undefined): Promise<{ x: number; y: number } | string> => {
          const handle = await this.#handle(word, "drag");
          if (typeof handle === "string") return this.#point(handle, "drag");
          if (word?.quoted !== true || !handle.error.startsWith("nothing here says")) return handle.error;
          const at = await this.#call<{ x: number; y: number } | string>(`K.textPoint(${JSON.stringify(word.text)})`);
          if (at === "none") return handle.error;
          if (at === "several") return `several things say ${quote(word.text)}; use a handle from outline`;
          return at;
        };
        const start = await place(words[1]);
        if (typeof start === "string") return { lines: [start] };
        const end = await place(words[split + 1]);
        if (typeof end === "string") return { lines: [end] };
        await this.#drag(start, end);
        wait = 2500;
        break;
      }
      case "upload": {
        // upload "/path/to/file.pdf", or upload b4 "/path/to/file.pdf" when there are several file fields.
        // The path, quoted or not; any other word but "to" / "in" names the field.
        const pathWord = words.slice(1).find((word) => /^(\/|~\/|[A-Za-z]:\\)/.test(word.text)) ?? words.slice(1).filter((word) => word.quoted).at(-1);
        const named = words.slice(1).filter((word) => word !== pathWord && !(!word.quoted && /^(to|into|in|on|the|file|field|input)$/i.test(word.text)));
        const given = pathWord?.text;
        if (given === undefined) return { lines: ['upload needs the file the user named, in quotes: upload "/Users/me/cv.pdf" (or upload b4 "/Users/me/cv.pdf")'] };
        const path = resolvePath(given.startsWith("~/") ? homedir() + sep + given.slice(2) : given);
        if (!isAbsolute(given) && !given.startsWith("~/")) return { lines: [`cannot upload ${quote(given)}: give the whole path of the file the user named`] };
        if (SECRET_FILE.test(path.startsWith(homedir()) ? path.slice(homedir().length) : path)) return { lines: [`will not upload ${quote(path)}: it looks like a key, a secret or a hidden file. Ask the user to upload it in the browser window themselves.`] };
        if (!existsSync(path) || !statSync(path).isFile()) return { lines: [`cannot upload ${quote(path)}: there is no such file`] };
        let field = named.length > 0 ? await this.#handle(named[0], "upload") : null;
        // Words that name no handle ("Choose file"): the page's only file field, if it has one.
        if (field !== null && typeof field !== "string") {
          if (!named[0]!.quoted || (await this.#call<string>("K.fileInput(null)")) !== "ok") return { lines: [field.error] };
          field = null;
        }
        const ready = await this.#call<string>(`K.fileInput(${JSON.stringify(field)})`);
        if (ready !== "ok") return { lines: [`cannot upload: ${ready === "gone" ? `${field} is not on this page` : ready}`] };
        const chosen = await page.send("Runtime.evaluate", { expression: "window.__kadamUpload", returnByValue: false });
        const objectId = (chosen.result as { objectId?: string } | undefined)?.objectId;
        if (objectId === undefined) return { lines: ["cannot upload: the file field went away"] };
        await page.send("DOM.setFileInputFiles", { files: [path], objectId });
        await page.send("Runtime.evaluate", { expression: "delete window.__kadamUpload" }).catch(() => undefined);
        prefix = [`chose ${quote(basename(path))} in the file field`];
        wait = 2500;
        break;
      }
      case "resize": {
        // resize 375 812 (a phone), or resize alone to undo it.
        const [width, height] = [Number(words[1]?.text), Number(words[2]?.text)];
        if (words[1] === undefined) {
          await page.send("Emulation.clearDeviceMetricsOverride");
          prefix = ["the window size is back to its own"];
        } else {
          if (!Number.isInteger(width) || !Number.isInteger(height) || width < 200 || height < 200 || width > 4000 || height > 4000) return { lines: ["resize needs a width and a height in pixels: resize 375 812"] };
          await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: false });
          prefix = [`the page is now ${width} by ${height}`];
        }
        wait = 2000;
        break;
      }
      default:
        return { lines: [`unknown step ${quote(verb)}; steps: open URL; click b3 | click "words" [in "row" | under "Heading"]; double click; right click; type f1 "text" | type "text"; press Enter; select s1 "Option"; check c2; uncheck c2; hover l2; drag b3 to b7; upload "/path/file" (a file the user named); scroll down; back; forward; reload; wait 2; wait for "words" [gone]; accept ["prompt text"]; find "words"; read ["Heading"]; outline; look; click at x y; resize 375 812; console; requests; tabs; tab 2; new tab URL; close tab 2`] };
    }
    if (!(await this.#settle(wait))) await this.#learnLive();
    if (asked !== null) prefix = [...prefix, ...this.#missing(asked)];
    // A link that opened another tab: go with it.
    const tabs = await this.#chrome!.tabs();
    const fresh = tabs.find((tab) => !tabsBefore.has(tab.id));
    if (fresh !== undefined) {
      await this.#attach(fresh);
      await this.#settle(10000);
      const after = await this.#snapshot();
      return { lines: [...prefix, `opened a new tab (${tabs.length} tabs; tabs lists them) at ${after.url} ${quote(after.title)}`, ...this.#takeNotes()], after, moved: true };
    }
    const after = await this.#snapshot();
    if (isNewPage(before, after)) {
      return { lines: [...prefix, `now at ${after.url} ${quote(after.title)}`, ...(after.captcha ? [CAPTCHA] : []), ...this.#takeNotes()], after, moved: true };
    }
    const change = describeChange(before, after, this.#live)
      .filter((line) => line !== `focus: ${target}` && line !== `focus: ${acted}`)
      .map((line) => target !== null && line.startsWith(`${target} "`) ? line.replace(/^(\S+) "(?:[^"\\]|\\.)*"(?: in "(?:[^"\\]|\\.)*")?: /, "$1: ") : line);
    if (change.length === 0) change.push("nothing changed");
    const said = prefix.length > 0 && change[0] === "nothing changed" ? prefix : [...prefix, ...change];
    // A dialog that covered the page closed: the page under it is new to the agent, so its first look follows.
    if (before.modal !== null && after.modal === null) return { lines: [...said, ...this.#takeNotes()], after, moved: true };
    return { lines: [...said, ...this.#takeNotes()], after };
  }

  /** `browse_read`: the text of the main part, the page, a handle, or the section under a heading. */
  async read(target?: string, options: { handles?: boolean; from?: number; max?: number } = {}): Promise<string[]> {
    await this.#snapshot();
    // A menu, side column or footer the outline folded: every thing in it, with handles.
    const part = /^(nav|aside|footer|header|search|form)\b/i.exec(target ?? "");
    if (part !== null && options.from === undefined) {
      const only = target!.trim().replace(/^\w+/, (word) => word.toLowerCase()).replace(/'/g, '"');
      const lines = await this.#outline(only);
      return lines.length > 1 ? lines.slice(1) : [`no part called ${only} here; outline shows the parts`];
    }
    const from = Math.max(0, Math.floor(options.from ?? 0));
    const max = Math.min(Math.max(200, Math.floor(options.max ?? 2000)), 40000);
    const result = await this.#call<{ label: string; text: string; total: number } | { error: string }>(`K.read(${JSON.stringify(target === undefined || target === "" ? null : target)}, ${options.handles === true}, ${from}, ${max})`);
    if ("error" in result) return [result.error];
    const end = from + result.text.length;
    const head = result.total <= max && from === 0 ? `${result.label}:` : `${result.label}, characters ${from}-${end} of ${result.total}:`;
    const lines = [head, result.text === "" ? "(no text)" : result.text];
    if (end < result.total) lines.push(`... ${result.total - end} more characters: read${target ? ` ${/^[a-z]\d+$|^(page|main)$/.test(target) ? target : quote(target)}` : ""} from ${end}`);
    return lines;
  }

  /** `browse_find`: handles whose words match, or where the words are in the text. */
  async find(words: string): Promise<string[]> {
    await this.#snapshot();
    const lines = await this.#call<string[]>(`K.find(${JSON.stringify(this.#state)}, ${JSON.stringify(words)})`);
    const nothing = (line: string): boolean => line.startsWith("nothing here says");
    for (const { frame } of await this.#usableFrames()) {
      try {
        const inner = await this.#frameCall<string[]>(frame, `K.find(${JSON.stringify(this.#state)}, ${JSON.stringify(words)})`);
        if (inner.some(nothing)) continue;
        if (lines.some(nothing)) lines.length = 0;
        lines.push(...inner.map((line) => `${line} in frame from ${new URL(frame.url).host}`));
      } catch { /* the frame went away */ }
    }
    return lines;
  }

  /** `browse_look`: a small picture of one thing, or of what is in the window. */
  async look(handle?: string): Promise<Picture | string> {
    await this.#snapshot();
    const chosen = handle === undefined || handle === "" ? null : handle;
    const box = await this.#call<{ x: number; y: number; width: number; height: number } | null>(`K.box(${JSON.stringify(chosen)})`);
    if (box === null) return `${handle} is not on this page; outline shows what is`;
    if (box.width < 1 || box.height < 1) return `cannot look at ${handle}: it is not shown`;
    // Small on purpose: a picture costs about width × height / 750 tokens.
    const scale = Math.min(1, 640 / box.width, chosen === null ? 1 : 640 / box.height);
    const shot = await this.#page!.send("Page.captureScreenshot", { format: "jpeg", quality: 70, captureBeyondViewport: chosen !== null, clip: { ...box, scale } });
    return { data: String(shot.data), width: Math.round(box.width * scale), height: Math.round(box.height * scale) };
  }

  /** `browse_tabs`: the list, or switch to, close or open one. */
  async tabs(action: { switchTo?: number; close?: number; open?: string; adopt?: string } = {}): Promise<string[]> {
    await this.#ensure();
    const chrome = this.#chrome!;
    let tabs = await chrome.tabs();
    const pick = (number: number): Target | null => tabs[number - 1] ?? null;
    if (action.open !== undefined) {
      const url = normalizeUrl(action.open);
      if (url === null) return [`cannot open ${quote(action.open)}: only http, https and file addresses`];
      const tab = await chrome.newTab(url);
      await this.#attach(tab);
      await this.#settle(12000);
      return [`opened a new tab`, ...(await this.#outline())];
    }
    if (action.adopt !== undefined) {
      if (!(chrome instanceof AttachedChrome)) return ["tab \"words\" is for your own Chrome (kadam-browse --attach); here, tab 2 picks from tabs"];
      const tab = await chrome.adopt(action.adopt);
      if (typeof tab === "string") return [tab];
      await chrome.activate(tab.id);
      await this.#attach(tab);
      return [`now using your tab ${quote(tab.title.slice(0, 50))}`, ...(await this.#outline())];
    }
    if (action.switchTo !== undefined) {
      const tab = pick(action.switchTo);
      if (tab === null) return [`there is no tab ${action.switchTo}; there are ${tabs.length}`];
      await chrome.activate(tab.id);
      await this.#attach(tab);
      return [`switched to tab ${action.switchTo}`, ...(await this.#outline())];
    }
    if (action.close !== undefined) {
      const tab = pick(action.close);
      if (tab === null) return [`there is no tab ${action.close}; there are ${tabs.length}`];
      if (tabs.length === 1) return ["cannot close the last tab"];
      if (chrome instanceof AttachedChrome && chrome.isUsers(tab.id)) return [`tab ${action.close} is your own tab; browse closes only tabs it opened (close it yourself if you want it gone)`];
      await chrome.closeTab(tab.id);
      await sleep(200);
      tabs = await chrome.tabs();
      if (tab.id === this.#tab) await this.#attach(tabs[0]!);
    }
    const listed = tabs.map((tab, index) => `${index + 1}${tab.id === this.#tab ? "*" : ""} ${quote(tab.title.slice(0, 50))} ${tab.url}`);
    if (chrome instanceof AttachedChrome) {
      const others = await chrome.othersCount();
      if (others > 0) listed.push(`(${others} tabs of yours are left alone; tab "words" uses one you name)`);
    }
    return listed;
  }

  /** Closes the window, waiting first for one still starting (so no Chrome is left behind). */
  async stop(): Promise<void> {
    this.#closed = true;
    if (this.#starting !== null) await this.#starting.catch(() => undefined);
    this.close();
  }

  close(): void {
    this.#closed = true;
    this.#page?.close();
    this.#page = null;
    this.#chrome?.close();
    this.#chrome = null;
  }
}

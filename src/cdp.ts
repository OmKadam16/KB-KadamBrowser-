// The DevTools protocol over Node's own WebSocket, so Kadam browse needs no
// packages. Copied from Kadam's drive (src/drive/chrome.ts) so this package
// stands alone.

import { existsSync } from "node:fs";

const CANDIDATES: readonly string[] = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
];

/** The Chrome to drive: KADAM_CHROME, or the first one installed. */
export function findChrome(): string | null {
  const chosen = process.env.KADAM_CHROME;
  if (chosen !== undefined && chosen !== "") return existsSync(chosen) ? chosen : null;
  return CANDIDATES.find((path) => existsSync(path)) ?? null;
}

type Listener = (params: Record<string, unknown>, sessionId?: string) => void;

/** One target (a tab, or the browser) over the DevTools protocol. */
export class Connection implements PageLink {
  readonly #socket: WebSocket;
  #next = 0;
  #closed = false;
  readonly #waiting = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  readonly #listeners = new Map<string, Set<Listener>>();

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown>; error?: { message: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };
      if (message.id !== undefined) {
        const waiting = this.#waiting.get(message.id);
        this.#waiting.delete(message.id);
        if (message.error !== undefined) waiting?.reject(new Error(message.error.message));
        else waiting?.resolve(message.result ?? {});
      } else if (message.method !== undefined) {
        for (const listener of this.#listeners.get(message.method) ?? []) listener(message.params ?? {}, message.sessionId);
      }
    });
    socket.addEventListener("close", () => {
      this.#closed = true;
      for (const waiting of this.#waiting.values()) waiting.reject(new Error("the tab was closed"));
      this.#waiting.clear();
    });
  }

  static async connect(url: string): Promise<Connection> {
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error("could not connect to Chrome")), { once: true });
    });
    return new Connection(socket);
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** A command to the tab, or with `sessionId` to a frame from another site inside it. */
  send(method: string, params: Record<string, unknown> = {}, timeout = 15000, sessionId?: string): Promise<Record<string, unknown>> {
    if (this.#closed) return Promise.reject(new Error("the tab was closed"));
    const id = ++this.#next;
    this.#socket.send(JSON.stringify(sessionId === undefined ? { id, method, params } : { id, method, params, sessionId }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        reject(new Error(`Chrome did not answer ${method} within ${timeout / 1000} seconds`));
      }, timeout);
      this.#waiting.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
    });
  }

  /** Listens; the function it returns stops listening. */
  on(method: string, listener: Listener): () => void {
    const listeners = this.#listeners.get(method) ?? new Set<Listener>();
    this.#listeners.set(method, listeners);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  /** Runs `expression` in the page and returns its JSON value. */
  async evaluate<T>(expression: string, timeout = 15000, sessionId?: string): Promise<T> {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, timeout, sessionId);
    const thrown = result.exceptionDetails as { exception?: { description?: string }; text?: string } | undefined;
    if (thrown !== undefined) throw new Error(thrown.exception?.description ?? thrown.text ?? "the page threw");
    return (result.result as { value: T }).value;
  }

  close(): void {
    this.#closed = true;
    this.#socket.close();
  }
}

/** What the session drives: a tab over its own socket, or a tab over the browser's one socket. */
export interface PageLink {
  readonly closed: boolean;
  send(method: string, params?: Record<string, unknown>, timeout?: number, sessionId?: string): Promise<Record<string, unknown>>;
  on(method: string, listener: Listener): () => void;
  evaluate<T>(expression: string, timeout?: number, sessionId?: string): Promise<T>;
  close(): void;
}

/**
 * D-59: one tab over the browser's socket (flat sessions). A Chrome whose user
 * turned on remote debugging at chrome://inspect gives only that one socket.
 * Events of this tab come with no session, as from a Connection; events of
 * frames inside it keep their own session.
 */
export class TabSession implements PageLink {
  readonly #browser: Connection;
  readonly #id: string;
  readonly #children = new Set<string>();
  readonly #off: (() => void)[] = [];
  #closed = false;

  private constructor(browser: Connection, id: string) {
    this.#browser = browser;
    this.#id = id;
    this.#off.push(browser.on("Target.attachedToTarget", (params, session) => {
      if (session === id || (session !== undefined && this.#children.has(session))) this.#children.add(String(params.sessionId));
    }));
    this.#off.push(browser.on("Target.detachedFromTarget", (params, session) => {
      if (String(params.sessionId) === id && session === undefined) this.#closed = true;
      else this.#children.delete(String(params.sessionId));
    }));
  }

  static async attach(browser: Connection, targetId: string): Promise<TabSession> {
    const result = await browser.send("Target.attachToTarget", { targetId, flatten: true });
    return new TabSession(browser, String(result.sessionId));
  }

  get closed(): boolean {
    return this.#closed || this.#browser.closed;
  }

  send(method: string, params: Record<string, unknown> = {}, timeout = 15000, sessionId?: string): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(new Error("the tab was closed"));
    return this.#browser.send(method, params, timeout, sessionId ?? this.#id);
  }

  on(method: string, listener: Listener): () => void {
    const off = this.#browser.on(method, (params, session) => {
      if (session === this.#id) listener(params, undefined);
      else if (session !== undefined && this.#children.has(session)) listener(params, session);
    });
    this.#off.push(off);
    return off;
  }

  async evaluate<T>(expression: string, timeout = 15000, sessionId?: string): Promise<T> {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, timeout, sessionId);
    const thrown = result.exceptionDetails as { exception?: { description?: string }; text?: string } | undefined;
    if (thrown !== undefined) throw new Error(thrown.exception?.description ?? thrown.text ?? "the page threw");
    return (result.result as { value: T }).value;
  }

  /** Lets go of the tab; the tab stays open. */
  close(): void {
    if (!this.#closed && !this.#browser.closed) void this.#browser.send("Target.detachFromTarget", { sessionId: this.#id }, 2000).catch(() => undefined);
    this.#closed = true;
    for (const off of this.#off) off();
  }
}

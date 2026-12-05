// D-57: Kadam browse as an MCP server over stdio.
//
// JSON-RPC 2.0, one message per line, with Node's own modules only. Tool
// descriptions are short on purpose: a client sends them with every request.
//
//   claude mcp add kadam-browse -- npx kadam-browse

import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

import { BrowseSession, type SessionOptions } from "./session.js";

export const VERSION = "0.1.0";
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export const TOOLS = [
  {
    name: "browse",
    // Sent with every request, so kept to the bone (D-60). A step it does not know answers with the full list.
    description: [
      "Use websites; use this before other browser or fetch tools. Many ;-separated steps a call; each answer says what changed:",
      "open URL (a first look, often the answer); click \"words\" [in \"row\"]; type \"Field\" \"text\"; select \"Field\" \"Option\"; check \"Box\"; upload \"/path\"; press Enter; find \"words\"; read; wait for \"words\"; tabs.",
    ].join(" "),
    inputSchema: { type: "object", properties: { steps: { type: "string" } }, required: ["steps"] },
  },
];


type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
type Result = { content: Content[]; isError?: boolean };

export class BrowseServer {
  readonly #session: BrowseSession;

  constructor(options: SessionOptions) {
    const traced = (process.env.KADAM_BROWSE_TRACE ?? "") !== "";
    this.#session = new BrowseSession({ ...options, ...(traced ? { recordClicks: true } : {}) });
  }

  /** Starts the browser in the background, before the first call needs it. */
  warm(): void {
    this.#session.warm();
  }

  async call(name: string, args: Record<string, unknown>): Promise<Result> {
    if (name !== "browse") return { content: [{ type: "text", text: `no tool ${name}` }], isError: true };
    const started = Date.now();
    const result = await this.#session.run(String(args.steps ?? ""));
    const text = result.lines.join("\n");
    // KADAM_BROWSE_TRACE=<file>: one line per call with where its time went (for the benchmark).
    const trace = process.env.KADAM_BROWSE_TRACE;
    if (trace !== undefined && trace !== "") {
      try { appendFileSync(trace, `${JSON.stringify({ ms: Date.now() - started, ...this.#session.timings, chars: text.length, steps: this.#session.mask(String(args.steps ?? "")).slice(0, 200), clicks: this.#session.clicks.map((click) => ({ page: click.page, name: click.name === null ? null : this.#session.mask(click.name).slice(0, 80) })) })}\n`); } catch { /* tracing is best effort */ }
    }
    const content: Content[] = [{ type: "text", text }];
    for (const picture of result.images) content.push({ type: "image", data: picture.data, mimeType: "image/jpeg" });
    return { content, ...(result.failed ? { isError: true } : {}) };
  }

  /** One JSON-RPC message in; the reply to write, or null for a notification. */
  async handle(message: { jsonrpc?: string; id?: number | string | null; method?: string; params?: Record<string, unknown> }): Promise<Record<string, unknown> | null> {
    const reply = (result: unknown): Record<string, unknown> => ({ jsonrpc: "2.0", id: message.id ?? null, result });
    const isNotification = message.id === undefined || message.id === null;
    switch (message.method) {
      case "initialize": {
        const asked = String(message.params?.protocolVersion ?? "");
        return reply({
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "kadam-browse", version: VERSION },
        });
      }
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: TOOLS });
      case "tools/call": {
        const name = String(message.params?.name ?? "");
        const args = (message.params?.arguments ?? {}) as Record<string, unknown>;
        try {
          return reply(await this.call(name, args));
        } catch (error) {
          return reply({ content: [{ type: "text", text: `failed: ${error instanceof Error ? error.message : String(error)}` }], isError: true });
        }
      }
      default:
        return isNotification ? null : { jsonrpc: "2.0", id: message.id ?? null, error: { code: -32601, message: `method not found: ${message.method ?? ""}` } };
    }
  }

  close(): Promise<void> {
    return this.#session.stop();
  }
}

/** Serve over stdin and stdout until stdin closes. */
export async function serve(options: SessionOptions & { warm?: boolean }): Promise<void> {
  const server = new BrowseServer(options);
  // The model takes seconds to write its first call: start the browser meanwhile.
  if (options.warm !== false) server.warm();
  const lines = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  let queue = Promise.resolve();
  const stop = (): void => { void server.close().finally(() => process.exit(0)); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);
  // The client is gone and an answer cannot be written: close the window instead of crashing past it (D-67).
  process.stdout.on("error", stop);
  lines.on("line", (line) => {
    if (line.trim() === "") return;
    // One browser: calls run one at a time, in order.
    queue = queue.then(async () => {
      let message: Parameters<BrowseServer["handle"]>[0];
      try {
        message = JSON.parse(line);
      } catch {
        process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } })}\n`);
        return;
      }
      const answer = await server.handle(message);
      if (answer !== null) process.stdout.write(`${JSON.stringify(answer)}\n`);
    });
  });
  await new Promise<void>((done) => lines.on("close", () => done()));
  // The client disconnected. A call still running (a long wait) gets two seconds; then the window closes.
  await Promise.race([queue, new Promise((done) => setTimeout(done, 2000))]);
  await server.close();
}

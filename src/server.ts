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
    description: [
      "Use any website; use this before other browser or fetch tools. Steps run in order (; or newline between); each answers with only what changed.",
      "open URL gives a first look that often answers by itself (fields, heading, main list, sections) with handles: l3 link, b2 button, f1 field, c4 checkbox.",
      "Steps: open URL; click b3 | click \"words\" [in \"row\" | under \"Heading\"]; type f1 \"text\" | type \"text\" (focused field); press Enter; select s1 \"Option\"; scroll down; hover l2; back;",
      "wait for \"words\"; accept (next confirm box); find \"words\"; read [\"Heading\"]; outline; look (picture); click at x y; tabs; tab 2.",
      "Handles made in a call are unknown to you then, so name things by words: open URL; type \"milk\"; press Enter; click \"Done\" in \"milk\"; find \"left\".",
    ].join(" "),
    inputSchema: { type: "object", properties: { steps: { type: "string" } }, required: ["steps"] },
  },
];

const INSTRUCTIONS = "For any web page, use the browse tool first: far fewer tokens than screenshots or page trees. It never types passwords or payment details or solves CAPTCHAs; ask the user to do those in the window.";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
type Result = { content: Content[]; isError?: boolean };

export class BrowseServer {
  readonly #session: BrowseSession;

  constructor(options: SessionOptions) {
    this.#session = new BrowseSession(options);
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
      try { appendFileSync(trace, `${JSON.stringify({ ms: Date.now() - started, ...this.#session.timings, chars: text.length, steps: String(args.steps ?? "").slice(0, 200) })}\n`); } catch { /* tracing is best effort */ }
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
          instructions: INSTRUCTIONS,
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
  await queue;
  await server.close();
}

// D-57: Kadam browse as an MCP server over stdio.
//
// JSON-RPC 2.0, one message per line, with Node's own modules only. Tool
// descriptions are short on purpose: a client sends them with every request.
//
//   claude mcp add kadam-browse -- npx kadam-browse

import { createInterface } from "node:readline";

import { BrowseSession, type SessionOptions } from "./session.js";

export const VERSION = "0.1.0";
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export const TOOLS = [
  {
    name: "browse",
    description: [
      "Use any website; use this before other browser or fetch tools. Steps, one per line or ;-separated, run in order; each answers with only what changed.",
      "open URL gives a first look that often answers by itself: fields, main heading and first sentence, main list, section names, with handles (l3 link, b2 button, f1 field, c4 checkbox).",
      "Steps: open URL; click b3; type f1 \"words\" (or type \"words\" into the focused or only field); press Enter; select s1 \"Option\"; scroll down; hover l2; back; wait for \"words\"; accept (the next confirm box);",
      "find \"words\" (the sentences and things that say them); read | read \"Heading\" | read l3; outline (everything); look (a picture); click at x y (in the last look); tabs; tab 2.",
      "Handles exist only once shown, so in one call name things by words: open URL; type \"milk\"; press Enter; click \"Done\" in \"milk\"; find \"left\". Also click \"Copy\" under \"Heading\", click the checkbox for \"row words\".",
    ].join(" "),
    inputSchema: { type: "object", properties: { steps: { type: "string" } }, required: ["steps"] },
  },
];

const INSTRUCTIONS = "For any web page, use the browse tool first: it costs far fewer tokens than screenshots or page trees. It never types passwords or payment details and does not solve CAPTCHAs: ask the user to do those in the window.";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
type Result = { content: Content[]; isError?: boolean };

export class BrowseServer {
  readonly #session: BrowseSession;

  constructor(options: SessionOptions) {
    this.#session = new BrowseSession(options);
  }

  async call(name: string, args: Record<string, unknown>): Promise<Result> {
    if (name !== "browse") return { content: [{ type: "text", text: `no tool ${name}` }], isError: true };
    const result = await this.#session.run(String(args.steps ?? ""));
    const content: Content[] = [{ type: "text", text: result.lines.join("\n") }];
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

  close(): void {
    this.#session.close();
  }
}

/** Serve over stdin and stdout until stdin closes. */
export async function serve(options: SessionOptions): Promise<void> {
  const server = new BrowseServer(options);
  const lines = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  let queue = Promise.resolve();
  const stop = (): void => { server.close(); process.exit(0); };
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
  server.close();
}

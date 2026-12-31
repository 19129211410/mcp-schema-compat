#!/usr/bin/env node
/**
 * Minimal zero-dependency stdio MCP server fixture for integration tests.
 * Implements JSON-RPC 2.0 `initialize`, `notifications/initialized`, and paginated `tools/list`.
 *
 * Pass `--paginate` to split tools across two cursor pages.
 * Pass `--hang` to intentionally stall (used to test timeout cleanup).
 */

import { createInterface } from "node:readline";

const args = new Set(process.argv.slice(2));
const shouldPaginate = args.has("--paginate");
const shouldHang = args.has("--hang");

const PAGE_1_TOOLS = [
  {
    name: "get_weather",
    description: "Fetch current weather for a city.",
    inputSchema: {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        city: {
          type: "string",
          description: "City name"
        },
        units: {
          type: "string",
          enum: ["metric", "imperial"],
          default: "metric"
        }
      },
      required: ["city"]
    }
  }
];

const PAGE_2_TOOLS = [
  {
    name: "echo_status",
    description: "Return status check.",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string" }
      },
      required: ["service"],
      additionalProperties: false
    }
  }
];

function writeMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

let initializedNotificationSeen = false;

const rl = createInterface({
  input: process.stdin,
  crlfDelay: Infinity
});

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }

  if (shouldHang) {
    return;
  }

  if (msg.method === "initialize") {
    writeMessage({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: msg.params?.protocolVersion ?? "2024-11-05",
        capabilities: {
          tools: {}
        },
        serverInfo: {
          name: "mock-mcp-server",
          version: "0.1.0"
        }
      }
    });
    return;
  }

  if (msg.method === "notifications/initialized") {
    initializedNotificationSeen = true;
    return;
  }

  if (msg.method === "tools/list") {
    if (!initializedNotificationSeen) {
      writeMessage({
        jsonrpc: "2.0",
        id: msg.id,
        error: {
          code: -32002,
          message: "Server not initialized: missing notifications/initialized"
        }
      });
      return;
    }

    if (shouldPaginate) {
      const cursor = msg.params?.cursor;
      if (!cursor) {
        writeMessage({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            tools: PAGE_1_TOOLS,
            nextCursor: "page-2"
          }
        });
      } else if (cursor === "page-2") {
        writeMessage({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            tools: PAGE_2_TOOLS
          }
        });
      } else {
        writeMessage({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32602, message: `Invalid cursor: ${cursor}` }
        });
      }
      return;
    }

    writeMessage({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        tools: [...PAGE_1_TOOLS, ...PAGE_2_TOOLS]
      }
    });
    return;
  }

  if (msg.id !== undefined) {
    writeMessage({
      jsonrpc: "2.0",
      id: msg.id,
      error: {
        code: -32601,
        message: `Method not found: ${msg.method}`
      }
    });
  }
});

rl.on("close", () => {
  process.exit(0);
});

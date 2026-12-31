import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parseCommand, probeStdioMcp } from "../src/stdio-probe.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MOCK_SERVER = join(__dirname, "fixtures", "mock-mcp-server.mjs");

describe("parseCommand", () => {
  it("parses quoted strings and preserves Windows path backslashes", () => {
    const parsed = parseCommand(`node "C:\\Program Files\\my server\\index.mjs" --port 3000`);
    assert.equal(parsed.cmd, "node");
    assert.deepEqual(parsed.args, ["C:\\Program Files\\my server\\index.mjs", "--port", "3000"]);
  });

  it("supports array input and rejects unterminated quotes", () => {
    assert.deepEqual(parseCommand(["node", "server.mjs"]), {
      cmd: "node",
      args: ["server.mjs"]
    });
    assert.throws(() => parseCommand('node "unterminated'), SyntaxError);
  });
});

describe("probeStdioMcp", () => {
  it("performs initialize -> notifications/initialized -> tools/list against mock stdio server", async () => {
    const result = await probeStdioMcp([process.execPath, MOCK_SERVER], { timeoutMs: 5000 });

    assert.equal(result.serverInfo?.name, "mock-mcp-server");
    assert.equal(result.protocolVersion, "2024-11-05");
    assert.equal(result.tools.length, 2);
    assert.deepEqual(
      result.tools.map((t) => t.name),
      ["get_weather", "echo_status"]
    );
  });

  it("follows tools/list nextCursor pagination transparently", async () => {
    const result = await probeStdioMcp([process.execPath, MOCK_SERVER, "--paginate"], {
      timeoutMs: 5000
    });

    assert.equal(result.tools.length, 2);
    assert.deepEqual(
      result.tools.map((t) => t.name),
      ["get_weather", "echo_status"]
    );
  });

  it("enforces timeoutMs and cleans up hanging child processes cleanly", async () => {
    const start = Date.now();
    await assert.rejects(
      () => probeStdioMcp([process.execPath, MOCK_SERVER, "--hang"], { timeoutMs: 300 }),
      /Timed out after 300ms/
    );
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 4000, `Expected fast cleanup after timeout, took ${elapsed}ms`);
  });
});

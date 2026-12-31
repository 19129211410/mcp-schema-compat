import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const CLI = join(ROOT, "bin", "mcp-schema-compat.mjs");
const SAMPLE = join(__dirname, "fixtures", "sample-tools.json");
const MOCK_SERVER = join(__dirname, "fixtures", "mock-mcp-server.mjs");

function runBin(args, env = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
    windowsHide: true
  });
}

describe("CLI (bin/mcp-schema-compat.mjs)", () => {
  it("prints --version and --help with exit code 0", () => {
    const ver = runBin(["--version"]);
    assert.equal(ver.status, 0);
    assert.equal(ver.stdout.trim(), "0.1.0");

    const help = runBin(["--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /Usage:/);
    assert.match(help.stdout, /lint --stdio/);
  });

  it("lints sample fixture in text, json, and markdown formats and honors --fail-on", () => {
    const textRes = runBin(["lint", SAMPLE, "--format", "text"]);
    assert.equal(textRes.status, 1, "sample fixture has provider errors so --fail-on error exits 1");
    assert.match(textRes.stdout, /MCP Schema Compatibility Report/);

    const jsonRes = runBin(["lint", SAMPLE, "--format", "json", "--fail-on", "none"]);
    assert.equal(jsonRes.status, 0);
    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.toolCount, 3);
    assert.ok(parsed.summary.totalErrors > 0);

    const mdRes = runBin([
      "lint",
      SAMPLE,
      "--targets",
      "openai,gemini",
      "--format",
      "markdown",
      "--fail-on",
      "none"
    ]);
    assert.equal(mdRes.status, 0);
    assert.match(mdRes.stdout, /\| Tool \| OpenAI strict \| Gemini parameters \|/);
  });

  it("writes Markdown matrix to $GITHUB_STEP_SUMMARY when --step-summary is passed", () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-schema-compat-test-"));
    const summaryFile = join(dir, "step-summary.md");
    try {
      const res = runBin(
        ["lint", SAMPLE, "--format", "text", "--step-summary", "--fail-on", "none"],
        { GITHUB_STEP_SUMMARY: summaryFile }
      );
      assert.equal(res.status, 0);
      const written = readFileSync(summaryFile, "utf8");
      assert.match(written, /## MCP Schema Compatibility Report/);
      assert.match(written, /`search_issues`/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("transforms sample fixture into valid JSON for each provider target", () => {
    for (const target of ["openai", "gemini", "gemini-json-schema", "anthropic"]) {
      const res = runBin(["transform", SAMPLE, "--target", target]);
      assert.equal(res.status, 0, `transform --target ${target} stderr: ${res.stderr}`);
      const parsed = JSON.parse(res.stdout);
      assert.equal(Array.isArray(parsed.tools), true);
      assert.equal(parsed.tools.length, 3);
    }
  });

  it("probes a real local stdio MCP server via lint --stdio", () => {
    const stdioCmd = `"${process.execPath}" "${MOCK_SERVER}"`;
    const res = runBin(["lint", "--stdio", stdioCmd, "--format", "json", "--fail-on", "none"]);
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    const report = JSON.parse(res.stdout);
    assert.equal(report.toolCount, 2);
    assert.deepEqual(
      report.tools.map((t) => t.name),
      ["get_weather", "echo_status"]
    );
    // echo_status passes OpenAI strict & Anthropic
    const echoRow = report.providerMatrix.find((r) => r.tool === "echo_status");
    assert.equal(echoRow.providers.openai.status, "pass");
    assert.equal(echoRow.providers.anthropic.status, "pass");
  });

  it("returns exit code 2 on invalid CLI usage", () => {
    const res = runBin(["unknown-cmd"]);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /Unknown command/);
  });

  it("executes action.yml composite runner and writes GITHUB_OUTPUT and GITHUB_STEP_SUMMARY", () => {
    const actionYaml = readFileSync(join(ROOT, "action.yml"), "utf8");
    const match = actionYaml.match(/node --input-type=module - <<'EOF'\r?\n([\s\S]*?)\r?\n\s*EOF/);
    assert.ok(match, "expected inline ESM script block in action.yml");
    const script = match[1].replace(/^ {8}/gm, "");

    const dir = mkdtempSync(join(tmpdir(), "mcp-schema-compat-action-"));
    const outFile = join(dir, "github-output.txt");
    const summaryFile = join(dir, "step-summary.md");
    try {
      const res = spawnSync(process.execPath, ["--input-type=module", "-"], {
        input: script,
        encoding: "utf8",
        windowsHide: true,
        env: {
          ...process.env,
          ACTION_PATH: ROOT,
          INPUT_FILE: SAMPLE,
          INPUT_STDIO_COMMAND: "",
          INPUT_TARGETS: "openai,gemini,gemini-json-schema,anthropic",
          INPUT_FAIL_ON: "none",
          INPUT_WRITE_SUMMARY: "true",
          INPUT_TIMEOUT_MS: "15000",
          GITHUB_OUTPUT: outFile,
          GITHUB_STEP_SUMMARY: summaryFile
        }
      });
      assert.equal(res.status, 0, `action script stderr: ${res.stderr}`);
      assert.match(res.stdout, /MCP Schema Compatibility Report/);

      const outputs = readFileSync(outFile, "utf8");
      assert.match(outputs, /status=fail/);
      assert.match(outputs, /error-count=\d+/);
      assert.match(outputs, /warning-count=\d+/);

      const summary = readFileSync(summaryFile, "utf8");
      assert.match(summary, /## MCP Schema Compatibility Report/);
      assert.match(summary, /`search_issues`/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

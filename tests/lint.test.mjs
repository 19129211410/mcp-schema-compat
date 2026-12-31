import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  lintToolSchemas,
  transformTools,
  formatLintText,
  formatLintJson,
  formatLintMarkdown
} from "../src/index.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SAMPLE_PATH = join(__dirname, "fixtures", "sample-tools.json");

describe("lintToolSchemas", () => {
  it("accepts { tools: [...] }, { result: { tools: [...] } }, and [...] inputs", async () => {
    const sample = JSON.parse(await readFile(SAMPLE_PATH, "utf8"));

    const r1 = lintToolSchemas(sample);
    const r2 = lintToolSchemas(sample.tools);
    const r3 = lintToolSchemas({ jsonrpc: "2.0", id: 2, result: sample });

    assert.equal(r1.toolCount, 3);
    assert.equal(r2.toolCount, 3);
    assert.equal(r3.toolCount, 3);
    assert.equal(r1.summary.totalErrors, r2.summary.totalErrors);
    assert.equal(r1.summary.totalErrors, r3.summary.totalErrors);

    // ping_service is clean for OpenAI, Gemini JSON Schema, Anthropic, and has only additionalProperties on Gemini parameters
    const pingRow = r1.providerMatrix.find((row) => row.tool === "ping_service");
    assert.ok(pingRow);
    assert.equal(pingRow.providers.openai.status, "pass");
    assert.equal(pingRow.providers.anthropic.status, "pass");
    assert.equal(pingRow.providers["gemini-json-schema"].status, "pass");
    assert.equal(pingRow.providers.gemini.status, "fail"); // additionalProperties is rejected by Gemini parameters

    // search_issues has errors across openai, gemini, gemini-json-schema, and anthropic ($schema)
    const searchRow = r1.providerMatrix.find((row) => row.tool === "search_issues");
    assert.ok(searchRow);
    assert.equal(searchRow.providers.openai.status, "fail");
    assert.equal(searchRow.providers.gemini.status, "fail");
    assert.equal(searchRow.providers.anthropic.status, "fail");

    // inspect_tree triggers REF_CYCLE warning without infinite recursion
    const treeReport = r1.tools.find((t) => t.name === "inspect_tree");
    assert.ok(treeReport);
    assert.equal(
      treeReport.warnings.some((w) => w.code === "REF_CYCLE"),
      true
    );
  });

  it("supports target filtering and rejects invalid target names", () => {
    const cleanTool = [
      {
        name: "simple_ping",
        inputSchema: {
          type: "object",
          properties: { host: { type: "string" } },
          required: ["host"],
          additionalProperties: false
        }
      }
    ];

    const report = lintToolSchemas(cleanTool, { targets: ["openai", "anthropic"] });
    assert.deepEqual(report.targets, ["openai", "anthropic"]);
    assert.equal(report.summary.status, "pass");
    assert.equal(report.summary.totalErrors, 0);
    assert.equal(report.summary.totalWarnings, 0);

    assert.throws(
      () => lintToolSchemas(cleanTool, { targets: ["nonexistent"] }),
      RangeError
    );
  });

  it("formats reports as text, valid JSON, and Markdown table", async () => {
    const sample = JSON.parse(await readFile(SAMPLE_PATH, "utf8"));
    const report = lintToolSchemas(sample);

    const text = formatLintText(report);
    assert.match(text, /MCP Schema Compatibility Report/);
    assert.match(text, /search_issues/);

    const jsonStr = formatLintJson(report);
    const reparsed = JSON.parse(jsonStr);
    assert.equal(reparsed.toolCount, 3);

    const md = formatLintMarkdown(report);
    assert.match(md, /## MCP Schema Compatibility Report/);
    assert.match(md, /\| Tool \| OpenAI strict \|/);
    assert.match(md, /`search_issues`/);
  });
});

describe("transformTools", () => {
  it("transforms full tools payload for every target so transformed output passes target lint", async () => {
    const sample = JSON.parse(await readFile(SAMPLE_PATH, "utf8"));

    for (const target of ["openai", "gemini", "gemini-json-schema", "anthropic"]) {
      const transformed = transformTools(sample, { target });
      assert.equal(transformed.errors.length, 0, `expected 0 transform errors for ${target}`);
      assert.equal(Array.isArray(transformed.output.tools), true);
      assert.equal(transformed.output.tools.length, 3);

      const relint = lintToolSchemas(transformed.output, { targets: [target] });
      assert.equal(
        relint.summary.totalErrors,
        0,
        `expected 0 lint errors after transforming for ${target}: ${JSON.stringify(relint.errors)}`
      );
    }
  });
});

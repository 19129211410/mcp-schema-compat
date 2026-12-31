#!/usr/bin/env node

import { readFile, writeFile, appendFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  VERSION,
  ALL_TARGETS,
  lintToolSchemas,
  transformTools,
  probeStdioMcp,
  formatLintText,
  formatLintJson,
  formatLintMarkdown
} from "../src/index.mjs";

const HELP_TEXT = `mcp-schema-compat v${VERSION}
Lint and transform MCP tools/list JSON Schemas for OpenAI strict mode, Google Gemini, and Anthropic.

Usage:
  mcp-schema-compat lint <file.json> [options]
  mcp-schema-compat lint --stdio "<command>" [options]
  mcp-schema-compat transform <file.json> --target <target> [options]
  mcp-schema-compat transform --stdio "<command>" --target <target> [options]

Commands:
  lint       Check MCP tool schemas for cross-provider compatibility.
  transform  Rewrite MCP tool schemas for a specific provider target (prints JSON).

Lint options:
  --stdio <cmd>          Spawn a local stdio MCP server and probe tools/list
  --targets <csv>        Comma-separated targets (default: ${ALL_TARGETS.join(",")})
  --format <fmt>         Output format: text | json | markdown (default: text)
  --step-summary         Append Markdown matrix to $GITHUB_STEP_SUMMARY if set
  --fail-on <level>      Exit 1 on: error | warning | none (default: error)
  --timeout <ms>         Timeout in ms for --stdio probe (default: 15000)

Transform options:
  --target <name>        Target provider: openai | gemini | gemini-json-schema | anthropic
  --stdio <cmd>          Spawn a local stdio MCP server and transform its tools/list
  --out <file.json>      Write transformed JSON to file instead of stdout
  --report-warnings      Print transformation warnings to stderr
  --timeout <ms>         Timeout in ms for --stdio probe (default: 15000)

Global options:
  -h, --help             Show this help message
  -v, --version          Show version number
`;

/**
 * Parse CLI arguments into command, positionals, and flags.
 * @param {string[]} argv
 */
function parseCliArgs(argv) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      flags.help = true;
      continue;
    }
    if (arg === "-v" || arg === "--version") {
      flags.version = true;
      continue;
    }
    if (arg === "--step-summary") {
      flags.stepSummary = true;
      continue;
    }
    if (arg === "--report-warnings") {
      flags.reportWarnings = true;
      continue;
    }

    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      let key;
      let val;
      if (eqIdx !== -1) {
        key = arg.slice(2, eqIdx);
        val = arg.slice(eqIdx + 1);
      } else {
        key = arg.slice(2);
        if (i + 1 >= argv.length) {
          throw new Error(`Missing value for option --${key}`);
        }
        val = argv[i + 1];
        i += 1;
      }

      if (
        !["stdio", "targets", "target", "format", "fail-on", "timeout", "out"].includes(key)
      ) {
        throw new Error(`Unknown option: --${key}`);
      }
      flags[key] = val;
      continue;
    }

    if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    }

    positionals.push(arg);
  }

  return { positionals, flags };
}

/**
 * Load MCP tools payload from either `--stdio <cmd>` or a JSON file path.
 * @param {string | undefined} filePath
 * @param {string | undefined} stdioCmd
 * @param {number} timeoutMs
 */
async function loadInput(filePath, stdioCmd, timeoutMs) {
  if (stdioCmd && filePath) {
    throw new Error("Specify either an input file path OR --stdio, not both.");
  }
  if (stdioCmd) {
    const probe = await probeStdioMcp(stdioCmd, { timeoutMs });
    return { tools: probe.tools };
  }
  if (!filePath) {
    throw new Error("Missing input file path or --stdio <command>.");
  }
  const absPath = resolve(process.cwd(), filePath);
  const rawText = await readFile(absPath, "utf8");
  try {
    return JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Failed to parse JSON in "${filePath}": ${err.message}`);
  }
}

/**
 * Parse positive integer timeout.
 * @param {string | undefined} raw
 * @returns {number}
 */
function parseTimeout(raw) {
  if (raw === undefined) return 15000;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid --timeout value "${raw}". Expected a positive number in milliseconds.`);
  }
  return num;
}

/**
 * Main CLI entry point.
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
export async function runCli(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\nRun with --help for usage.\n`);
    return 2;
  }

  const { positionals, flags } = parsed;

  if (flags.help || (positionals.length === 0 && !flags.version)) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  if (flags.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }

  const command = positionals[0];
  const filePath = positionals[1];

  try {
    const timeoutMs = parseTimeout(flags.timeout);

    if (command === "lint") {
      const targets = flags.targets
        ? flags.targets
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean)
        : [...ALL_TARGETS];

      const format = flags.format ?? "text";
      if (!["text", "json", "markdown"].includes(format)) {
        throw new Error(`Invalid --format "${format}". Expected text, json, or markdown.`);
      }

      const failOn = flags["fail-on"] ?? "error";
      if (!["error", "warning", "none"].includes(failOn)) {
        throw new Error(`Invalid --fail-on "${failOn}". Expected error, warning, or none.`);
      }

      const input = await loadInput(filePath, flags.stdio, timeoutMs);
      const report = lintToolSchemas(input, { targets });

      let rendered;
      if (format === "json") rendered = formatLintJson(report);
      else if (format === "markdown") rendered = formatLintMarkdown(report);
      else rendered = formatLintText(report);

      process.stdout.write(rendered.endsWith("\n") ? rendered : `${rendered}\n`);

      if (flags.stepSummary && process.env.GITHUB_STEP_SUMMARY) {
        const md = formatLintMarkdown(report);
        await appendFile(process.env.GITHUB_STEP_SUMMARY, `${md}\n`, "utf8");
      }

      if (failOn === "error" && report.summary.totalErrors > 0) return 1;
      if (
        failOn === "warning" &&
        (report.summary.totalErrors > 0 || report.summary.totalWarnings > 0)
      ) {
        return 1;
      }
      return 0;
    }

    if (command === "transform") {
      const target = flags.target;
      if (!target) {
        throw new Error(
          `Missing required --target option. Choose one of: ${ALL_TARGETS.join(", ")}.`
        );
      }

      const input = await loadInput(filePath, flags.stdio, timeoutMs);
      const result = transformTools(input, { target });

      const jsonText = `${JSON.stringify(result.output, null, 2)}\n`;
      if (flags.out) {
        await writeFile(resolve(process.cwd(), flags.out), jsonText, "utf8");
      } else {
        process.stdout.write(jsonText);
      }

      if (flags.reportWarnings) {
        for (const w of result.warnings) {
          const toolPrefix = w.tool ? `[${w.tool}] ` : "";
          process.stderr.write(`WARN ${toolPrefix}${w.code} at ${w.path}: ${w.message}\n`);
        }
        for (const e of result.errors) {
          const toolPrefix = e.tool ? `[${e.tool}] ` : "";
          process.stderr.write(`ERROR ${toolPrefix}${e.code} at ${e.path}: ${e.message}\n`);
        }
      }

      return result.errors.length > 0 ? 1 : 0;
    }

    throw new Error(`Unknown command "${command}". Expected "lint" or "transform".`);
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    return 2;
  }
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    const scriptPath = realpathSync(fileURLToPath(import.meta.url));
    const entryPath = realpathSync(resolve(process.argv[1]));
    if (process.platform === "win32") {
      return scriptPath.toLowerCase() === entryPath.toLowerCase();
    }
    return scriptPath === entryPath;
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  runCli().then((code) => {
    process.exitCode = code;
  });
}
